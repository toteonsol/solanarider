"use client";
/**
 * Live Phoenix market feed · the wave's source of truth.
 *
 * Phoenix's public websocket (wss://perp-api.phoenix.trade/v1/ws) carries the
 * selected market's `orderbook` (bid/ask/mid) and `fills` (every taker print,
 * each with the Solana transaction that settled it). The wave is a ring of
 * mids sampled on a steady clock, seeded from Phoenix's 1-minute candles so it
 * is never flat on open. If the socket drops, the order book is polled over
 * HTTP so the wave keeps moving.
 */
import { useEffect, useRef, useState } from "react";
import { PHOENIX, fetchPhoenixCandles, fetchPhoenixContext, fetchPhoenixTouch, type PhoenixMarket } from "./config";

export interface TapeTrade {
  px: number;
  size: number;
  side: "buy" | "sell";
  txid?: string;
  block?: number;
  t: number;
}

export interface MarketView {
  connected: boolean;
  market: PhoenixMarket | null;
  mid: number;
  bid: number;
  ask: number;
  /** price at the start of the seeded hour, for the change */
  prev: number;
  /** mids, oldest → newest, one per SAMPLE_MS */
  series: number[];
  tape: TapeTrade[];
  headBlock: number;
}

const SAMPLE_MS = 500;
const SERIES_LEN = 240; // two minutes of wave at 2 samples a second
const TAPE_LEN = 30;

type Lvl = [number, number];
type Msg = Record<string, unknown>;

/** Stretch a short candle history into SERIES_LEN points so the opening wave has shape. */
function resample(xs: number[], n: number): number[] {
  if (xs.length < 2) return xs;
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const f = (i / (n - 1)) * (xs.length - 1);
    const a = Math.floor(f);
    const b = Math.min(xs.length - 1, a + 1);
    out.push(xs[a] + (xs[b] - xs[a]) * (f - a));
  }
  return out;
}

/** Subscribe to one Phoenix market's book + fills. Shared by the hook and the worlds' LiveFeed. */
export function openPhoenixSocket(
  symbol: string,
  on: { book?: (bids: Lvl[], asks: Lvl[]) => void; fills?: (fills: Msg[]) => void; status?: (open: boolean) => void },
) {
  let ws: WebSocket | null = null;
  let dead = false;
  let retry = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const connect = () => {
    if (dead || typeof WebSocket === "undefined") return;
    ws = new WebSocket(PHOENIX.wsUrl);
    ws.onopen = () => {
      retry = 0;
      ws?.send(JSON.stringify({ type: "subscribe", subscription: { channel: "orderbook", symbol } }));
      ws?.send(JSON.stringify({ type: "subscribe", subscription: { channel: "fills", marketSymbol: symbol } }));
      on.status?.(true);
    };
    ws.onmessage = (ev) => {
      let d: Msg;
      try {
        d = JSON.parse(ev.data as string);
      } catch {
        return;
      }
      if (d.channel === "orderbook" && d.symbol === symbol) {
        const ob = (d.orderbook ?? {}) as { bids?: Lvl[]; asks?: Lvl[] };
        on.book?.(ob.bids ?? [], ob.asks ?? []);
      } else if (d.channel === "fills" && Array.isArray(d.fills)) {
        on.fills?.((d.fills as Msg[]).filter((f) => !f.marketSymbol || f.marketSymbol === symbol));
      }
    };
    ws.onclose = () => {
      on.status?.(false);
      if (dead) return;
      const delay = [1000, 2000, 4000, 8000, 15000][Math.min(retry++, 4)];
      timer = setTimeout(connect, delay);
    };
  };
  connect();
  return () => {
    dead = true;
    clearTimeout(timer);
    ws?.close();
  };
}

/** a Phoenix fill → a tape row. baseQty is signed: + taker bought, − taker sold. */
export function fillToTape(f: Msg): TapeTrade | null {
  const q = Number(f.baseQty);
  const px = Number(f.price);
  if (!q || !px) return null;
  const ts = f.timestamp;
  const t = typeof ts === "number" ? (ts < 1e11 ? ts * 1000 : ts) : Date.parse(String(ts)) || Date.now();
  return { px, size: Math.abs(q), side: q > 0 ? "buy" : "sell", txid: typeof f.transactionSignature === "string" ? f.transactionSignature : undefined, t };
}

export function useMarketFeed(asset: string): MarketView {
  const [view, setView] = useState<MarketView>({
    connected: false,
    market: null,
    mid: 0,
    bid: 0,
    ask: 0,
    prev: 0,
    series: [],
    tape: [],
    headBlock: 0,
  });
  const live = useRef({ mid: 0, bid: 0, ask: 0, prev: 0, lastBook: 0 });

  useEffect(() => {
    let dead = false;
    let series: number[] = [];
    let tape: TapeTrade[] = [];
    let market: PhoenixMarket | null = null;
    let connected = false;
    let close: (() => void) | null = null;

    const publish = () => {
      if (dead) return;
      const l = live.current;
      setView({ connected, market, mid: l.mid, bid: l.bid, ask: l.ask, prev: l.prev, series, tape, headBlock: 0 });
    };

    (async () => {
      const ctx = await fetchPhoenixContext().catch(() => null);
      if (dead) return;
      market = ctx?.markets[asset] ?? null;
      if (!market) {
        const t = await fetchPhoenixTouch(asset);
        if (dead || !t.mid) return;
        market = { id: 0, name: asset, makerFeeBps: 0.5, takerFeeBps: 3.5, bid: t.bid, ask: t.ask, mid: t.mid, fundingHourly: 0 };
      }
      live.current = { mid: market.mid, bid: market.bid, ask: market.ask, prev: 0, lastBook: Date.now() };
      const hist = await fetchPhoenixCandles(asset, 60).catch(() => []);
      if (dead) return;
      live.current.prev = hist[0] ?? 0;
      series = resample([...hist.slice(-30), market.mid].filter(Boolean), SERIES_LEN);
      publish();
      close = openPhoenixSocket(asset, {
        status: (o) => {
          connected = o;
          publish();
        },
        book: (bids, asks) => {
          const bid = Number(bids[0]?.[0]) || 0;
          const ask = Number(asks[0]?.[0]) || 0;
          if (!bid || !ask || ask <= bid) return;
          live.current = { ...live.current, bid, ask, mid: (bid + ask) / 2, lastBook: Date.now() };
        },
        fills: (fs) => {
          const fresh = fs.map(fillToTape).filter((x): x is TapeTrade => !!x);
          if (!fresh.length) return;
          tape = [...fresh.reverse(), ...tape].slice(0, TAPE_LEN);
          publish();
        },
      });
    })();

    const tick = setInterval(() => {
      const mid = live.current.mid;
      if (!mid) return;
      series = [...series, mid].slice(-SERIES_LEN);
      publish();
    }, SAMPLE_MS);
    // HTTP fallback: if the socket has been quiet for 5 s, poll the book
    const poll = setInterval(async () => {
      if (Date.now() - live.current.lastBook < 5000) return;
      const t = await fetchPhoenixTouch(asset);
      if (t.mid) live.current = { ...live.current, ...t, lastBook: Date.now() };
    }, 2500);

    return () => {
      dead = true;
      clearInterval(tick);
      clearInterval(poll);
      close?.();
    };
  }, [asset]);

  return view;
}
