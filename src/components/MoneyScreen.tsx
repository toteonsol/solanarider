"use client";
/**
 * Money · the rider's Solana wallet, their Phoenix account, and the trade key.
 *
 *   Wallet (Phantom / Solflare) ── one approval ─▶ trade key = position authority
 *        │  owns the Phoenix account (USDC)            │  holds a little SOL for fees
 *        │                                             │  places and closes orders only
 *        └────────── withdraw: trade key SOL back ◀────┘
 *
 * USDC collateral is deposited and withdrawn on phoenix.trade itself; it
 * never passes through this app.
 */
import { useState } from "react";
import { useSolana } from "@/lib/wallet/solana";
import { PHOENIX } from "@/lib/phoenix/config";
import { GAS_SEED_SOL } from "@/lib/phoenix/rise";
import { addressUrl } from "@/lib/solana";
import { usd, qty, short } from "@/lib/fmt";
import { LoginCard } from "./LoginCard";
import { Logbook } from "./Logbook";
import { ActionStatus, type ActionState } from "./ActionStatus";
import { radio } from "@/lib/radio";

export function MoneyScreen() {
  const sol = useSolana();
  const [st, setSt] = useState<ActionState>({ phase: "idle" });
  const [showBackup, setShowBackup] = useState(false);
  const [restore, setRestore] = useState("");
  const [copied, setCopied] = useState(false);

  if (!sol.owner) {
    return (
      <div className="mx-auto w-full max-w-lg space-y-4 px-4 py-4">
        <LoginCard />
        <HowItFlows />
        <Logbook owner={null} />
      </div>
    );
  }

  const act = async (label: string, f: () => Promise<string | null>, done: string, line: string) => {
    setSt({ phase: "busy", step: label });
    const sig = await f();
    if (sig) {
      setSt({ phase: "done", title: done, lines: [line], txs: [{ label: done, hash: sig }] });
      radio({ kind: "wallet", tone: "good", title: done, body: line, tx: sig });
    } else setSt({ phase: "error", message: sol.lastError() || "It did not go through. Nothing moved.", hint: "Nothing moved. Fix the line above and try again." });
  };

  const k = sol.key;
  return (
    <div className="mx-auto grid w-full max-w-5xl gap-4 px-4 py-4 lg:grid-cols-2">
      <div className="space-y-4">
        <section className="card px-5 py-4">
          <div className="flex items-center justify-between">
            <span className="label">Your wallet · {sol.walletName}</span>
            <button className="label hover:text-lavender" onClick={() => void sol.disconnect()}>
              Disconnect
            </button>
          </div>
          <a href={addressUrl(sol.owner)} target="_blank" rel="noreferrer" className="num mt-1 block truncate text-sm text-lavender">
            {short(sol.owner)} ↗
          </a>
          <div className="mt-3 grid grid-cols-2 gap-3">
            <div>
              <div className="label !text-[10px]">SOL in wallet</div>
              <div className="num text-2xl font-semibold">{sol.ownerSol == null ? "…" : qty(sol.ownerSol, 4)}</div>
            </div>
            <div>
              <div className="label !text-[10px]">USDC on Phoenix</div>
              <div className="num text-2xl font-semibold">{sol.collateral == null ? "…" : usd(sol.collateral)}</div>
            </div>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <a className="btn btn-ghost text-center" href={PHOENIX.appUrl} target="_blank" rel="noreferrer">
              Deposit USDC on Phoenix ↗
            </a>
            <button className="btn btn-ghost" onClick={() => void sol.refresh()}>
              Refresh
            </button>
          </div>
          {sol.collateral === 0 && (
            <p className="mt-3 text-xs text-amber">
              No USDC on Phoenix yet. Open phoenix.trade with this wallet and deposit a few USDC. Each live clip needs a third of its size as
              margin (a $10 clip needs about $4).
            </p>
          )}
        </section>

        <section className="card px-5 py-4">
          <div className="flex items-center justify-between">
            <span className="label">Trade key · fees only</span>
            {k && (
              <a href={addressUrl(k.pubkey)} target="_blank" rel="noreferrer" className="label hover:text-lavender">
                {short(k.pubkey)} ↗
              </a>
            )}
          </div>
          {!k?.delegated ? (
            <>
              <p className="mt-2 text-sm text-lavender/90">
                One signature from your wallet makes a small trade key in this browser the position authority of your Phoenix account (Phoenix&apos;s
                own delegate-trader instruction) and sends it {GAS_SEED_SOL} SOL for network fees, enough for hundreds of orders. The key can place
                and close orders. It can never withdraw your USDC.
              </p>
              <button
                className="btn btn-primary glow mt-3 w-full !py-3.5"
                disabled={!!sol.busy}
                onClick={() => void act("Waiting for your wallet…", sol.approve, "Trade key approved", "Lane changes can now trade on Phoenix. Open Trade and go live.")}
              >
                {sol.busy ? "Waiting for your wallet…" : "Approve the trade key"}
              </button>
            </>
          ) : (
            <>
              {!k.backedUp && (
                <div role="alert" className="mt-3 border-2 border-amber bg-amber/10 p-3">
                  <div className="display text-[13px] font-black uppercase text-amber">Save your key now</div>
                  <p className="mt-1 text-[12.5px] leading-snug text-lavender">
                    This key exists only in this browser. If you clear site data or switch devices it is gone, with the SOL on it. Copy the backup
                    line and keep it somewhere private.
                  </p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button
                      className="btn btn-primary !px-3"
                      onClick={() => void navigator.clipboard.writeText(sol.backupText() ?? "").then(() => setCopied(true), () => setShowBackup(true))}
                    >
                      {copied ? "Copied. Paste it somewhere safe" : "Copy backup line"}
                    </button>
                    <button className="btn btn-ghost !px-3" disabled={!copied && !showBackup} onClick={sol.markBackedUp}>
                      I saved it
                    </button>
                  </div>
                </div>
              )}
              <div className="mt-3 grid grid-cols-2 gap-3">
                <div>
                  <div className="label !text-[10px]">SOL for fees</div>
                  <div className="num text-2xl font-semibold">{sol.keySol == null ? "…" : qty(sol.keySol, 5)}</div>
                </div>
                <div>
                  <div className="label !text-[10px]">orders it pays for</div>
                  <div className="num text-2xl font-semibold">{sol.keySol == null ? "…" : sol.ordersLeft.toLocaleString()}</div>
                </div>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <button
                  className="btn btn-ghost"
                  disabled={!!sol.busy}
                  onClick={() => void act("Waiting for your wallet…", () => sol.topUp(), `Funded the trade key with ${GAS_SEED_SOL} SOL`, "More orders paid for.")}
                >
                  Fund +{GAS_SEED_SOL} SOL
                </button>
                <button
                  className="btn btn-ghost"
                  disabled={!!sol.busy || !sol.keySol}
                  onClick={() => void act("Sending SOL back to your wallet…", sol.withdraw, "Trade key SOL sent back to your wallet", "The trade key is empty. Fund it again any time.")}
                >
                  Withdraw to wallet
                </button>
              </div>
              <div className="mt-3 flex flex-wrap gap-3 text-[11px]">
                <button className="label hover:text-lavender" onClick={() => setShowBackup((v) => !v)}>
                  {showBackup ? "hide backup" : "back up this key"}
                </button>
                <button className="label hover:text-lavender" onClick={() => void sol.approve()}>
                  approve again
                </button>
              </div>
              {showBackup && (
                <p className="num mt-2 break-all rounded-xl border border-line bg-ink-3 px-3 py-2 text-[11px] text-lavender">
                  Keep this line private. It controls only the fee SOL and trading on your Phoenix account, never withdrawals.
                  <br />
                  {sol.backupText()}
                </p>
              )}
            </>
          )}
          {!k && <p className="mt-3 text-[12px] text-amber">Approved a key here before? Paste its backup line below instead of approving a new one, so you do not pay for fees twice.</p>}
          {!k && (
            <div className="mt-2 flex gap-2">
              <input
                value={restore}
                onChange={(e) => setRestore(e.target.value)}
                placeholder="restore a backed-up trade key"
                autoComplete="off"
                spellCheck={false}
                className="min-w-0 flex-1 rounded-xl border border-line bg-ink-3 px-3 py-2 text-[12px] outline-none"
              />
              <button className="btn btn-ghost !px-3" disabled={!restore} onClick={() => sol.restore(restore)}>
                Restore
              </button>
            </div>
          )}
          <ActionStatus s={st} onClear={() => setSt({ phase: "idle" })} />
        </section>
      </div>

      <div className="space-y-4">
        <HowItFlows />
        <Logbook owner={sol.owner} />
      </div>
    </div>
  );
}

function HowItFlows() {
  return (
    <section className="card px-5 py-4 text-sm leading-relaxed">
      <div className="label mb-2">How the money flows</div>
      <ol className="list-decimal space-y-1 pl-5 text-lavender/90">
        <li>Connect Phantom or Solflare. It owns your Phoenix account.</li>
        <li>Deposit a few USDC on phoenix.trade. That is your margin, and it stays in your Phoenix account.</li>
        <li>Approve the trade key once. It gets a little SOL for fees and can only place and close orders. The key lives only in this browser: clearing site data makes a new one, and the old key's fee SOL stays behind unless you backed it up.</li>
        <li>Ride. Each lane change is one IOC order on Phoenix, a Solana transaction you can open.</li>
        <li>Withdraw the fee SOL back to your wallet any time, and your USDC on phoenix.trade.</li>
      </ol>
    </section>
  );
}
