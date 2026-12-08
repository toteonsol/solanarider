"use client";
import { useSolana } from "@/lib/wallet/solana";

/** Connect a Solana wallet (Phantom or Solflare). It owns the Phoenix account. */
export function LoginCard({ compact = false }: { compact?: boolean }) {
  const sol = useSolana();
  return (
    <section className={`card px-5 ${compact ? "py-4" : "py-6"}`}>
      <div className="label">Solana wallet</div>
      <h2 className="font-display mt-1 text-2xl font-bold">Connect Phantom or Solflare</h2>
      <p className="mt-1 text-sm text-lavender/80">
        Your wallet owns your Phoenix account and your USDC. Solana Rider never asks it to sign a trade: it signs one approval that lets a
        small trade key in this browser place and close orders for you. That key can never withdraw.
      </p>
      <div className="mt-4 space-y-2">
        {sol.hasWallet ? (
          <button className="btn btn-primary glow w-full !py-4" disabled={!!sol.busy} onClick={() => void sol.connect()}>
            {sol.busy ? "Waiting for your wallet…" : `Connect ${sol.walletName}`}
          </button>
        ) : (
          <a className="btn btn-primary glow block w-full !py-4 text-center" href="https://phantom.com/download" target="_blank" rel="noreferrer">
            Get Phantom (or Solflare) to go live
          </a>
        )}
      </div>
      {sol.error && <p className="mt-2 text-sm text-pink">{sol.error}</p>}
    </section>
  );
}
