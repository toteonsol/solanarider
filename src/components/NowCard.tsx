"use client";
/**
 * NOW · the one next move, Solana edition. Computed from what this rider has
 * actually done, so a newcomer never explores to find the next step:
 *
 *   free lap → connect wallet → USDC on Phoenix → approve trade key → first live ride → Passenger
 */
import { useEffect, useState } from "react";
import { listRides } from "@/lib/game/rideLog";
import { useSolana } from "@/lib/wallet/solana";

interface Step {
  key: string;
  label: string;
  title: string;
  body: string;
  cta: string;
  go: () => void;
}

export function NowCard({
  onPlay,
  onWallet,
  onTrade,
  onPassenger,
}: {
  onPlay: () => void;
  onWallet: () => void;
  onTrade: () => void;
  onPassenger: () => void;
}) {
  const sol = useSolana();
  const [rides, setRides] = useState({ any: 0, live: 0 });
  useEffect(() => {
    const read = () => {
      const all = listRides();
      setRides({ any: all.length, live: all.filter((r) => r.live).length });
    };
    read();
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, []);

  const steps: Step[] = [
    {
      key: "lap",
      label: "free lap",
      title: "Take a free lap.",
      body: "No wallet, no risk, about two minutes. You steer on Phoenix's live order book, and the game shows what a real trade would have done.",
      cta: "▶ start a free lap",
      go: onPlay,
    },
    {
      key: "wallet",
      label: "wallet",
      title: "Connect Phantom or Solflare.",
      body: "Your wallet owns your Phoenix account. It never signs a trade, only one approval.",
      cta: "connect wallet",
      go: onWallet,
    },
    {
      key: "usdc",
      label: "USDC",
      title: "Put a few USDC on Phoenix.",
      body: "Phoenix margins in USDC. Open phoenix.trade, connect the same wallet and deposit. If it asks for an invite, mine is XZA68CP3. The money stays in your own Phoenix account.",
      cta: "open phoenix.trade",
      go: () => window.open("https://phoenix.trade", "_blank", "noopener"),
    },
    {
      key: "key",
      label: "trade key",
      title: "Approve the trade key.",
      body: "One signature lets a small key in this browser place and close orders on your Phoenix account. It can never withdraw.",
      cta: "approve trade key",
      go: onWallet,
    },
    {
      key: "live",
      label: "go live",
      title: "Ride it for real.",
      body: "Arm the engine and pick a world. Every lane you hold is a tiny, capped, auto-closed Phoenix order, one Solana transaction each.",
      cta: "go live →",
      go: onTrade,
    },
    {
      key: "passenger",
      label: "passenger",
      title: "Let Passenger drive.",
      body: "The autopilot rides Phoenix's live order flow inside the same rails, and hands you a P&L and risk receipt.",
      cta: "try passenger",
      go: onPassenger,
    },
  ];
  const done = [rides.any > 0, !!sol.owner, (sol.collateral ?? 0) > 0, !!sol.key?.delegated, rides.live > 0, false];
  const at = Math.max(0, done.findIndex((d) => !d));
  const s = steps[at];

  return (
    <div className="gp-e2 relative mx-auto mt-4 w-full max-w-[560px] border-2 border-papaya bg-ink-soft text-left">
      <div className="h-[2px] w-full bg-papaya" aria-hidden />
      <div className="p-4">
        <div className="display text-[11px] font-bold uppercase tracking-[0.16em] text-papaya">Your next move</div>
        <div className="display mt-1 text-[22px] font-black leading-tight text-bone">{s.title}</div>
        <p className="mt-1.5 text-[13px] leading-snug text-flat">{s.body}</p>
        <button onClick={s.go} className="gp-btn gp-btn-primary display mt-3 w-full border-2 border-papaya bg-papaya px-4 py-3 text-[13px] font-black uppercase tracking-wide text-ink min-[480px]:w-auto">
          {s.cta}
        </button>
        <ol className="mt-4 flex items-center gap-1" aria-label="your progress">
          {steps.map((x, i) => (
            <li key={x.key} className="flex min-w-0 flex-1 flex-col items-center gap-1">
              <span className={`h-[5px] w-full ${done[i] ? "bg-chart" : i === at ? "bg-papaya" : "bg-steel/60"}`} />
              <span className={`truncate text-[9px] font-bold uppercase tracking-[0.08em] ${i === at ? "text-papaya" : done[i] ? "text-chart" : "text-flat-dim"}`}>
                {x.label}
              </span>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
