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
import { PHOENIX_TAKER_BPS } from "@/lib/phoenix/config";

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

  private async pos() {
    const p = await fetchOnChainPosition(this.authority, this.symbol);
    if (!p) throw new Error("Could not read your Phoenix position on chain, so no order was sent.");
    return p;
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
      let after = await this.pos();
      // a fresh fill can take a few seconds to show on the RPC
      for (let i = 0; i < 4 && (after.baseUnits - before.baseUnits) * side <= 0; i++) {
        await new Promise((r) => setTimeout(r, 1200));
        after = await this.pos();
      }
      const moved = (after.baseUnits - before.baseUnits) * side;
      if (moved <= 0) {
        return { ok: false, error: ack.status === "unknown" ? ack.error : "IOC found no liquidity inside the limit; nothing filled", txid: ack.signature };
      }
      return { ok: true, px: after.entryPx || mid, size: moved, fee: (moved * (after.entryPx || mid) * PHOENIX_TAKER_BPS) / 1e4, txid: ack.signature };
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
      const left = await this.pos();
      const closed = Math.abs(p.baseUnits) - Math.abs(left.baseUnits);
      if (closed <= 0) return { ok: false, error: ack.status === "unknown" ? ack.error : "close found no liquidity inside the limit", txid: ack.signature };
      return { ok: true, px: mid, size: closed, fee: (closed * mid * PHOENIX_TAKER_BPS) / 1e4, txid: ack.signature };
    } catch (e) {
      return { ok: false, error: short(e) };
    }
  }
}

function short(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  return m.split("\n")[0].slice(0, 160);
}
