"use client";
/** If a position is still open on Phoenix outside a live ride, say so on every
 *  screen and offer one tap to close it. */
import { useCallback, useEffect, useState } from "react";
import { useSolana } from "@/lib/wallet/solana";
import { fetchOnChainPosition } from "@/lib/phoenix/rise";
import { fetchPhoenixTouch } from "@/lib/phoenix/config";
import { keypairFrom } from "@/lib/phoenix/agent";
import { PhoenixExecutor } from "@/lib/ride/phoenixExecutor";

const MARKETS = ["SOL", "BTC", "ETH", "HYPE"];
type Open = { symbol: string; units: number };

export default function OpenPositionBar() {
  const sol = useSolana();
  const [open, setOpen] = useState<Open[]>([]);
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState("");

  const read = useCallback(async () => {
    if (!sol.owner) return setOpen([]);
    const rows = await Promise.all(MARKETS.map(async (symbol) => ({ symbol, p: await fetchOnChainPosition(sol.owner!, symbol).catch(() => null) })));
    setOpen(rows.filter((r) => r.p && r.p.baseUnits !== 0).map((r) => ({ symbol: r.symbol, units: r.p!.baseUnits })));
  }, [sol.owner]);

  useEffect(() => {
    void read();
    const t = setInterval(read, 8000);
    return () => clearInterval(t);
  }, [read]);

  const close = async (symbol: string) => {
    if (!sol.owner || !sol.key?.delegated) return setNote("Approve the trade key in Money, or close on phoenix.trade.");
    setBusy(symbol);
    setNote("");
    try {
      const { mid } = await fetchPhoenixTouch(symbol);
      const r = await new PhoenixExecutor(keypairFrom(sol.key), sol.owner, symbol).close(mid);
      if (!r.ok) setNote(`${r.error ?? "The close did not go through."} Close it on phoenix.trade.`);
    } finally {
      setBusy("");
      setTimeout(() => void read(), 2000);
    }
  };

  if (!open.length) return null;
  return (
    <div role="alert" className="fixed inset-x-0 bottom-0 z-[120] border-t-2 border-blood bg-ink px-4 py-3 text-center text-[13px] text-bone">
      {open.map((o) => (
        <div key={o.symbol} className="flex flex-wrap items-center justify-center gap-3">
          <span><b>Open on Phoenix:</b> {o.units > 0 ? "long" : "short"} {Math.abs(o.units)} {o.symbol}. It stays open, gaining or losing, until closed.</span>
          <button onClick={() => void close(o.symbol)} disabled={!!busy} className="display border-2 border-blood bg-blood px-4 py-1.5 text-[11px] font-black uppercase text-ink">
            {busy === o.symbol ? "closing…" : "close it now"}
          </button>
        </div>
      ))}
      {note && <div className="mt-1 text-[12px] text-amber">{note}</div>}
    </div>
  );
}
