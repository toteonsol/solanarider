/**
 * Phoenix executor · each lane change is one IOC market order on Phoenix,
 * signed by the rider's trade key (the delegated position authority of their
 * own Phoenix account) and landed on Solana.
 *
 * A landed transaction is not a fill: the size and entry come from the
 * trader account read back on chain after the order, so the receipt can't
 * drift from the venue. Every order carries a price limit (SLIP from mid), and
 * a close is reduce-only and sized to the real on-chain position.
 */
import type { Keypair } from "@solana/web3.js";
import type { ExecResult, Executor } from "./engine";
import { fetchOnChainPosition, placeOrder } from "@/lib/phoenix/rise";
import { PHOENIX, PHOENIX_TAKER_BPS } from "@/lib/phoenix/config";

/** Worst price an IOC may fill at, as a fraction of mid. */
const SLIP = 0.004;

export class PhoenixExecutor implements Executor {
  readonly kind = "phoenix" as const;

  constructor(
    private signer: Keypair,
    /** the owner wallet whose Phoenix account the trade key trades for */
    private authority: string,
    private symbol: string,
  ) {}

  /** Phoenix's own trade record, newest first. It is the venue's word on what
   *  filled, and it does not depend on the public RPC being fresh. */
  private async history(): Promise<Trade[]> {
    try {
      const r = await fetch(`${PHOENIX.apiUrl}/v1/trader/${this.authority}/trades-history?limit=15`, { cache: "no-store" });
      if (!r.ok) return [];
      const j = (await r.json()) as { data?: Trade[] };
      return (j.data ?? []).filter((t) => t.marketSymbol === this.symbol);
    } catch {
      return [];
    }
  }

  /** The open position: the chain, cross-checked against the trade record. */
  private async pos() {
    const [p, h] = await Promise.all([fetchOnChainPosition(this.authority, this.symbol).catch(() => null), this.history()]);
    const last = h[0];
    const recent = last && Date.now() - Date.parse(last.timestamp) < 15 * 60_000;
    if (recent && (!p || p.baseUnits === 0) && Number(last.baseLotsAfter) !== 0) {
      return { baseUnits: Number(last.baseLotsAfter), entryPx: Number(last.price) };
    }
    if (!p) throw new Error("Could not read your Phoenix position, so no order was sent. Try again in a moment.");
    return p;
  }

  /** What one of our own transactions filled, once Phoenix has recorded it. */
  private async filled(signature: string | undefined, beforeUnits: number) {
    for (let i = 0; i < 8; i++) {
      await new Promise((r) => setTimeout(r, i ? 1200 : 500));
      const mine = signature ? (await this.history()).filter((t) => t.signature === signature) : [];
      if (mine.length) {
        const size = mine.reduce((n, t) => n + Math.abs(Number(t.baseLotsDelta)), 0);
        return { size, px: Number(mine[0].price) };
      }
      const now = await fetchOnChainPosition(this.authority, this.symbol).catch(() => null);
      if (now && now.baseUnits !== beforeUnits) return { size: Math.abs(now.baseUnits - beforeUnits), px: now.entryPx };
    }
    return null;
  }

  async open(side: 1 | -1, usd: number, mid: number): Promise<ExecResult> {
    try {
      const before = await this.pos();
      const size = usd / mid;
      const limit = side > 0 ? mid * (1 + SLIP) : mid * (1 - SLIP);
      const ack = await placeOrder(
        { symbol: this.symbol, side: side > 0 ? "long" : "short", baseSize: size, priceLimitUsd: limit, type: "market", authority: this.authority },
        this.signer,
      );
      if (ack.status === "rejected") return { ok: false, error: ack.error };
      const f = await this.filled(ack.signature, before.baseUnits);
      if (!f) return { ok: false, error: "Sent, but no fill seen. Check phoenix.trade before riding on.", txid: ack.signature };
      const px = f.px || mid;
      return { ok: true, px, size: f.size, fee: (f.size * px * PHOENIX_TAKER_BPS) / 1e4, txid: ack.signature };
    } catch (e) {
      return { ok: false, error: short(e) };
    }
  }

  async close(mid: number): Promise<ExecResult> {
    try {
      const p = await this.pos();
      if (p.baseUnits === 0) return { ok: true, size: 0, fee: 0, px: mid };
      const long = p.baseUnits > 0;
      const limit = long ? mid * (1 - SLIP) : mid * (1 + SLIP);
      const ack = await placeOrder(
        { symbol: this.symbol, side: long ? "short" : "long", baseSize: Math.abs(p.baseUnits), priceLimitUsd: limit, reduceOnly: true, type: "market", authority: this.authority },
        this.signer,
      );
      if (ack.status === "rejected") return { ok: false, error: ack.error };
      const f = await this.filled(ack.signature, p.baseUnits);
      if (!f) return { ok: false, error: "Close sent, but not confirmed yet. Check phoenix.trade.", txid: ack.signature };
      const px = f.px || mid;
      return { ok: true, px, size: f.size, fee: (f.size * px * PHOENIX_TAKER_BPS) / 1e4, txid: ack.signature };
    } catch (e) {
      return { ok: false, error: short(e) };
    }
  }
}

type Trade = { marketSymbol: string; signature: string; timestamp: string; baseLotsAfter: string; baseLotsDelta: string; price: string };

function short(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  return m.split("\n")[0].slice(0, 160);
}
