"use client";
/**
 * The live bridge · RIDE, SURFER and PULSE drive real Phoenix orders on Solana.
 *
 * Every world speaks the same three refs:
 *   setTargetRef(side)  a lane / band / beat changed: +1 long, 0 flat, −1 short
 *   flattenRef()        the run ended: close everything
 *   realRef             what really happened: volume, fees, fills, pnl, last
 *
 * Behind them sits the RideEngine with the Phoenix executor: each lane change
 * becomes one IOC market order on Phoenix, signed by the rider's trade key
 * (the delegated position authority of their own Phoenix account), inside the
 * rails (clip cap, stop, max loss, throttle, flatten on every exit). In
 * Passenger mode the autopilot picks the band from Phoenix's live order flow
 * and the world just rides along.
 *
 * Practice (not armed) leaves every ref unset, so the worlds play exactly as
 * the free game always has.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { RideEngine, DEFAULT_RAILS, netPnl, type Band, type Rails, type RideState } from "./engine";
import { PhoenixExecutor } from "./phoenixExecutor";
import { Passenger, readSignal } from "./passenger";
import { pushRideTx, takeRideTxids } from "./session";
import { useMarketFeed } from "@/lib/phoenix/market";
import { fetchOnChainPosition } from "@/lib/phoenix/rise";
import { keypairFrom } from "@/lib/phoenix/agent";
import { useSolana } from "@/lib/wallet/solana";
import { setRideAsset } from "@/lib/game/liveFeed";
import { setRideAddress } from "./session";
import { saveReceipt, type Receipt } from "./receipts";
import { submitLiveRide } from "@/lib/game/backend";
import { radio } from "@/lib/radio";
import { logActivity } from "@/lib/activity";

export type DriveMode = "turbo" | "passenger";
/** where live orders come from: the rider's own Phoenix account, through the trade key */
export type Route = "phoenix";

export interface RealSnapshot {
  volume: number;
  fees: number;
  fills: number;
  pnl: number;
  feesInPnl?: boolean;
  last: string | null;
  note?: string | null;
  asset?: string;
  race?: { volume: number; net: number; targetUsd: number; maxLossUsd: number; startedAt: number | null };
}

const LEVERAGE = 3;

export function useLiveBridge(asset: string) {
  const sol = useSolana();
  const route: Route = "phoenix";
  const feed = useMarketFeed(asset);
  const [armed, setArmed] = useState(false);
  const [mode, setMode] = useState<DriveMode>("turbo");
  const [rails, setRails] = useState<Rails>(DEFAULT_RAILS);
  const [state, setState] = useState<RideState | null>(null);
  const [armError, setArmError] = useState("");
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  /** the venue's own view of the position, read from Phoenix (not the engine's) */
  const [venuePos, setVenuePos] = useState<{ side: 1 | -1 | 0; size: number; entry: number; pnl: number | null; at: number } | null>(null);
  const engine = useRef<RideEngine | null>(null);
  const passenger = useRef(new Passenger());

  const setTargetRef = useRef<((side: number) => void) | null>(null);
  const flattenRef = useRef<(() => void) | null>(null);
  const realRef = useRef<RealSnapshot | null>(null);
  const feedRef = useRef(feed);
  feedRef.current = feed;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const [sitOut, setSitOutState] = useState(false);
  const sitOutRef = useRef(false);
  const setSitOut = useCallback((v: boolean) => {
    sitOutRef.current = v;
    setSitOutState(v);
    if (v) engine.current?.setTarget(0);
    radio(
      v
        ? { kind: "tip", tone: "info", title: "Sitting out on the line", body: "Your position is closed and new lanes won't trade until you tap Back in. The world keeps playing as practice." }
        : { kind: "tip", tone: "good", title: "Back in", body: "Lane changes trade again." },
    );
  }, []);

  useEffect(() => setRideAsset(asset), [asset]);

  // live trading honours a region list (Phoenix's own terms still apply on top)
  const [region, setRegion] = useState<{ country: string | null; blocked: boolean }>({ country: null, blocked: false });
  useEffect(() => {
    fetch("/api/geo", { cache: "no-store" })
      .then((r) => r.json())
      .then((g: { country: string | null; blocked: boolean }) => setRegion({ country: g.country, blocked: !!g.blocked }))
      .catch(() => {});
  }, []);

  const marginNeeded = rails.clipUsd / LEVERAGE;
  const ready = {
    wallet: !!sol.owner,
    gas: sol.ordersLeft >= 10,
    account: !!sol.key?.delegated,
    margin: (sol.collateral ?? 0) >= marginNeeded * 1.2,
  };
  const canArm = ready.wallet && ready.gas && ready.account && ready.margin && !!feed.market && !region.blocked;

  /** Arm: build the engine and publish the refs the worlds call. */
  const arm = useCallback(async () => {
    setArmError("");
    if (region.blocked) return setArmError(`Live trading is off in your region (${region.country}). Practice is open to everyone.`);
    const m = feedRef.current.market;
    if (!m) return setArmError("Waiting for the Phoenix market feed.");
    if (!sol.owner || !sol.key?.delegated) return setArmError("Connect your wallet and approve the trade key in Money first.");
    const pos = await fetchOnChainPosition(sol.owner, m.name).catch(() => null);
    if (!pos) return setArmError("Could not read your Phoenix position on chain. Try again in a moment.");
    if (pos.baseUnits !== 0) {
      return setArmError(`You already hold a ${pos.baseUnits > 0 ? "long" : "short"} ${m.name} on Phoenix. Close it first so the ride starts flat.`);
    }
    const exec = new PhoenixExecutor(keypairFrom(sol.key), sol.owner, m.name);
    const owner: string | null = sol.owner;
    const e = new RideEngine(exec, rails);
    let seen = 0;
    let told = "";
    const autopilot = modeRef.current === "passenger";
    e.subscribe((s) => {
      setState(s);
      // a refused or unseen order is said out loud, never swallowed
      if (s.lastError && s.lastError !== told) radio({ kind: "ride", tone: "warn", title: "That order did not go through", body: s.lastError, asset: m.name });
      told = s.lastError;
      // collect every fill's tx before a final submit can take the trail
      for (; seen < s.fills.length; seen++) {
        const f = s.fills[seen];
        pushRideTx(f.txid);
        const fmtPx = f.px >= 100 ? f.px.toLocaleString("en-US", { maximumFractionDigits: 1 }) : f.px.toPrecision(5);
        if (f.reason !== "stop" && f.reason !== "take")
          radio({
            kind: "ride",
            tone: f.action === "close" ? (f.pnl != null && f.pnl < 0 ? "warn" : "good") : "info",
            title:
              f.action === "close"
                ? `Closed ${m.name} @ ${fmtPx}${f.pnl != null ? ` · ${f.pnl >= 0 ? "+" : "−"}$${Math.abs(f.pnl).toFixed(2)}` : ""}`
                : `${f.action === "open-long" ? "LONG" : "SHORT"} ${f.size.toLocaleString("en-US", { maximumFractionDigits: 5 })} ${m.name} @ ${fmtPx}`,
            body: `${autopilot ? "Passenger" : "You"} · $${f.notional.toFixed(2)} on Phoenix · settled on Solana`,
            asset: m.name,
            tx: f.txid,
          });
        if (f.reason === "stop")
          radio({ kind: "ride", tone: "warn", title: `Stop hit on ${m.name}`, body: `Price moved ${e.rails.stopPct}% against the position, so it closed${f.pnl != null ? ` at ${f.pnl >= 0 ? "+" : "−"}$${Math.abs(f.pnl).toFixed(2)}` : ""}. That's the rail doing its job: small loss, ride goes on.`, asset: m.name, tx: f.txid });
        else if (f.reason === "take")
          radio({ kind: "ride", tone: "good", title: `Take-profit on ${m.name}`, body: `Price moved ${e.rails.takePct}% your way, so the gain was banked${f.pnl != null ? `: +$${Math.abs(f.pnl).toFixed(2)}` : ""}.`, asset: m.name, tx: f.txid });
      }
      if (s.status === "ended" && engine.current === e) {
        const rec = saveReceipt(s, { asset: m.name, mode: "live", autopilot, rails: e.rails, owner, lastMid: feedRef.current.mid });
        setReceipt(rec);
        logActivity({ owner, kind: "ride", route: "passkey", receipt: rec });
        radio({
          kind: "ride",
          tone: rec.net >= 0 ? "good" : "warn",
          title: `${s.endReason === "end" ? "Timer · " : s.endReason === "loss-limit" ? "Max loss · " : ""}${autopilot ? "Passenger" : "Your"} ride on ${m.name} ended: ${rec.net >= 0 ? "+" : "−"}$${Math.abs(rec.net).toFixed(2)} · receipt ready`,
          body: `${rec.trades} round trips, $${Math.round(rec.volume)} volume, $${rec.fees.toFixed(2)} fees, ${rec.wipeouts} stop${rec.wipeouts === 1 ? "" : "s"}. Every fill is on the receipt with its Solana transaction.`,
          asset: m.name,
          tx: rec.fills.find((x) => x.txid)?.txid,
        });
        if (rec.wipeouts >= 2)
          radio({ kind: "tip", tone: "info", title: "Tip · stops kept hitting", body: "When the stop keeps firing, the market is choppier than your stop is wide. Widen it a little, or sit on the line (flat) until the swell picks a side." });
        else if (rec.trades >= 6 && rec.fees > Math.abs(rec.realized))
          radio({ kind: "tip", tone: "info", title: "Tip · fees outran the moves", body: "Lots of quick flips paid more in fees than the price moved. Hold a lane longer, or let Passenger pace it." });
        if (s.fills.length) {
          submitLiveRide({
            owner,
            mode: autopilot ? "passenger" : "drive",
            asset: m.name,
            volume: s.volume,
            fees: s.fees,
            pnl: rec.net,
            fills: s.fills.length,
            txids: takeRideTxids(),
          });
        }
      }
      const f = s.fills[s.fills.length - 1];
      realRef.current = {
        volume: s.volume,
        fees: s.fees,
        fills: s.fills.length,
        // realised net already carries the closes' fees; open fees ride in `fees`
        pnl: s.realized + (s.size ? s.size * (feedRef.current.mid - s.entryPx) : 0),
        feesInPnl: false,
        asset: m.name,
        last: f ? `${f.action === "close" ? "closed" : f.action === "open-long" ? "long" : "short"} @ ${f.px.toPrecision(5)}` : null,
        note: s.busy ? "sending to Phoenix on Solana…" : s.lastError || null,
        race: {
          volume: s.volume,
          net: netPnl(s, feedRef.current.mid),
          targetUsd: rails.clipUsd * 20,
          maxLossUsd: rails.lossLimitUsd,
          startedAt: s.startedAt || null,
        },
      };
    });
    takeRideTxids(); // a fresh trail for this ride
    setReceipt(null);
    setRideAddress(owner);
    passenger.current = new Passenger();
    e.start();
    engine.current = e;
    sitOutRef.current = false;
    setSitOutState(false);
    setTargetRef.current = (side: number) => {
      if (modeRef.current === "passenger") return; // the autopilot steers
      if (sitOutRef.current) return; // sitting out: lanes don't trade
      e.setTarget((side > 0 ? 1 : side < 0 ? -1 : 0) as Band);
    };
    flattenRef.current = () => {
      void e.end(feedRef.current.mid, "rider");
    };
    setArmed(true);
  }, [sol.owner, sol.key, rails, region]);

  const disarm = useCallback(async () => {
    const e = engine.current;
    if (e && e.state.status === "riding") await e.end(feedRef.current.mid, "rider");
    engine.current = null;
    setTargetRef.current = null;
    flattenRef.current = null;
    setArmed(false);
    void sol.refresh();
  }, [sol]);

  // the heartbeat: every feed sample ticks the engine (rails, stop, reconcile)
  useEffect(() => {
    const e = engine.current;
    if (!e || e.state.status !== "riding" || !feed.mid) return;
    if (mode === "passenger" && !sitOutRef.current) {
      const sig = readSignal(feed.series, feed.tape);
      const want = passenger.current.decide(sig.signal, e.state.band);
      if (want !== e.state.target) e.setTarget(want);
    }
    void e.tick(feed.mid, mode === "passenger" ? "passenger" : "player");
  }, [feed.series, feed.mid, feed.tape, mode]);

  // a ride the rails ended (timer, max loss) leaves live mode cleanly, so the
  // receipt shows and the cockpit is ready for the next one
  useEffect(() => {
    if (armed && state?.status === "ended") {
      setTargetRef.current = null;
      flattenRef.current = null;
      engine.current = null;
      setArmed(false);
      void sol.refresh();
    }
  }, [armed, state?.status, sol]);

  // never leave a position open behind a closed tab or screen
  useEffect(
    () => () => {
      const e = engine.current;
      if (e && e.state.status === "riding") void e.end(feedRef.current.mid, "left");
    },
    [],
  );

  /** Live controls from the cockpit (work in both drive modes). */
  const closeNow = useCallback(() => engine.current?.setTarget(0), []);
  const flip = useCallback(() => {
    const e = engine.current;
    if (e && e.state.band !== 0) e.setTarget((-e.state.band) as Band);
  }, []);
  const tuneRails = useCallback((r: Partial<Rails>) => {
    setRails((cur) => ({ ...cur, ...r }));
    engine.current?.setRails(r);
  }, []);

  // the venue's own numbers, polled while live (proof next to the game)
  useEffect(() => {
    if (!armed) {
      setVenuePos(null);
      return;
    }
    let dead = false;
    const read = async () => {
      const m = feedRef.current.market;
      if (!m) return;
      try {
        if (sol.owner) {
          const p = await fetchOnChainPosition(sol.owner, m.name);
          if (!dead && p)
            setVenuePos(
              p.baseUnits
                ? { side: p.baseUnits > 0 ? 1 : -1, size: Math.abs(p.baseUnits), entry: p.entryPx, pnl: p.baseUnits * ((feedRef.current.mid || p.entryPx) - p.entryPx), at: Date.now() }
                : { side: 0, size: 0, entry: 0, pnl: null, at: Date.now() },
            );
        }
      } catch {}
    };
    void read();
    const t = setInterval(read, 2500);
    return () => {
      dead = true;
      clearInterval(t);
    };
  }, [armed, sol.owner]);

  return {
    feed,
    sitOut,
    setSitOut,
    venuePos,
    closeNow,
    flip,
    tuneRails,
    sol,
    route,
    receipt,
    dismissReceipt: () => setReceipt(null),
    armed,
    arm,
    disarm,
    canArm,
    ready,
    armError,
    region,
    mode,
    setMode,
    rails,
    setRails,
    state,
    signal: readSignal(feed.series, feed.tape),
    refs: { setTargetRef, flattenRef, realRef },
  };
}

export type LiveBridge = ReturnType<typeof useLiveBridge>;
