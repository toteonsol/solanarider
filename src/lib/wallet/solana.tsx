"use client";
/**
 * The rider's Solana side, in one provider.
 *
 *   owner wallet   Phantom or Solflare. Holds the rider's SOL and owns their
 *                  Phoenix account (USDC collateral, positions). Signs only
 *                  the one-time approval, top-ups, nothing per trade.
 *   trade key      a fresh Solana keypair made in this browser. The owner
 *                  makes it the position authority of their Phoenix account
 *                  (Phoenix's delegate-trader instruction), so it can place
 *                  and close orders but can never withdraw. It holds only a
 *                  little SOL for network fees, which can be sent back to
 *                  the owner wallet at any time.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { PublicKey } from "@solana/web3.js";
import { connectOwner, disconnectOwner, getSolanaProvider, ownerSignAndSend } from "@/lib/phoenix/phantom";
import {
  createPhoenixKey,
  findPhoenixKeyByAuthority,
  importPhoenixBackup,
  keypairFrom,
  phoenixBackupText,
  repinPhoenixKey,
  type PhoenixKey,
} from "@/lib/phoenix/agent";
import { approvalProblem, buildDelegationTx, buildGasTopUpTx, friendlyPhoenixError, GAS_SEED_SOL, phxOrdersLeft, sweepGasToOwner } from "@/lib/phoenix/rise";
import { fetchPhoenixCollateral, fetchSolBalance } from "@/lib/phoenix/config";
import { logActivity } from "@/lib/activity";

export interface SolanaWallet {
  /** an injected Solana wallet (Phantom or Solflare) exists in this browser */
  hasWallet: boolean;
  walletName: string;
  owner: string | null;
  key: PhoenixKey | null;
  ownerSol: number | null;
  keySol: number | null;
  /** the owner's USDC collateral on Phoenix · null = not read yet */
  collateral: number | null;
  ordersLeft: number;
  busy: string;
  error: string;
  connect: () => Promise<void>;
  disconnect: () => Promise<void>;
  /** make (or reuse) the trade key and sign the one-time approval + fee seed */
  approve: () => Promise<string | null>;
  /** the reason the last action failed, readable right after it returns */
  lastError: () => string;
  topUp: (sol?: number) => Promise<string | null>;
  /** send the trade key's SOL back to the owner wallet */
  withdraw: () => Promise<string | null>;
  refresh: () => Promise<void>;
  backupText: () => string | null;
  markBackedUp: () => void;
  restore: (text: string) => void;
}

const Ctx = createContext<SolanaWallet | null>(null);
const OWNER_KEY = "sr-owner";

export function SolanaProvider({ children }: { children: React.ReactNode }) {
  const [hasWallet, setHasWallet] = useState(false);
  const [walletName, setWalletName] = useState("Phantom");
  const [owner, setOwner] = useState<string | null>(null);
  const [key, setKey] = useState<PhoenixKey | null>(null);
  const [ownerSol, setOwnerSol] = useState<number | null>(null);
  const [keySol, setKeySol] = useState<number | null>(null);
  const [collateral, setCollateral] = useState<number | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    // wallets inject a moment after load
    const look = () => {
      const p = getSolanaProvider();
      setHasWallet(!!p);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const w = window as any;
      setWalletName(w.phantom?.solana || w.solana?.isPhantom ? "Phantom" : w.solflare ? "Solflare" : "Phantom");
    };
    look();
    const t = setTimeout(look, 800);
    try {
      const o = localStorage.getItem(OWNER_KEY);
      if (o) {
        setOwner(o);
        setKey(findPhoenixKeyByAuthority(o)?.key ?? null);
      }
    } catch {}
    return () => clearTimeout(t);
  }, []);

  const refresh = useCallback(async () => {
    if (!owner) return;
    const [o, k, c] = await Promise.all([
      fetchSolBalance(owner),
      key ? fetchSolBalance(key.pubkey) : Promise.resolve(null),
      fetchPhoenixCollateral(owner),
    ]);
    setOwnerSol(o);
    setKeySol(k);
    if (c !== null) setCollateral(c);
  }, [owner, key]);

  useEffect(() => {
    if (!owner) return;
    void refresh();
    const t = setInterval(() => void refresh(), 15_000);
    return () => clearInterval(t);
  }, [owner, refresh]);

  const errorRef = useRef("");

  const run = async <T,>(label: string, f: () => Promise<T>): Promise<T | null> => {
    setBusy(label);
    setError("");
    errorRef.current = "";
    try {
      return await f();
    } catch (e) {
      const raw = e instanceof Error ? e.message : String((e as { message?: string })?.message ?? e);
      const why = friendlyPhoenixError(raw.split("\n")[0].slice(0, 200));
      errorRef.current = why;
      setError(why);
      return null;
    } finally {
      setBusy("");
    }
  };

  const connect = useCallback(async () => {
    await run("connecting", async () => {
      const pk = await connectOwner();
      setOwner(pk);
      setKey(findPhoenixKeyByAuthority(pk)?.key ?? null);
      try {
        localStorage.setItem(OWNER_KEY, pk);
      } catch {}
    });
  }, []);

  const disconnect = useCallback(async () => {
    await disconnectOwner();
    setOwner(null);
    setKey(null);
    setOwnerSol(null);
    setKeySol(null);
    setCollateral(null);
    try {
      localStorage.removeItem(OWNER_KEY);
    } catch {}
  }, []);

  const approve = useCallback(async () => {
    if (!owner) return null;
    return run("waiting for your wallet", async () => {
      const k = key ?? createPhoenixKey(owner, owner);
      setKey(k);
      const seed = (keySol ?? 0) < GAS_SEED_SOL / 2;
      const tx = await buildDelegationTx(owner, k.pubkey, seed);
      if (!tx) throw new Error("Phoenix could not build the approval right now. Try again in a moment.");
      // simulate first, so a wallet with no Phoenix account or too little SOL
      // is told why instead of seeing a bare wallet failure
      const why = await approvalProblem(tx);
      if (why) throw new Error(why);
      const sig = await ownerSignAndSend(tx);
      const next = repinPhoenixKey(k, { delegated: true });
      setKey(next);
      logActivity({ owner, kind: "deposit", route: "passkey", amount: seed ? GAS_SEED_SOL : 0, created: true, txs: [{ label: "approve trade key", hash: sig }] });
      setTimeout(() => void refresh(), 2500);
      return sig;
    });
  }, [owner, key, keySol, refresh]);

  const topUp = useCallback(
    async (sol = GAS_SEED_SOL) => {
      if (!owner || !key) return null;
      return run("waiting for your wallet", async () => {
        const tx = await buildGasTopUpTx(owner, key.pubkey, sol);
        if (!tx) throw new Error("Could not build the top-up. Try again.");
        const sig = await ownerSignAndSend(tx);
        logActivity({ owner, kind: "deposit", route: "passkey", amount: sol, txs: [{ label: "fund trade key", hash: sig }] });
        setTimeout(() => void refresh(), 2500);
        return sig;
      });
    },
    [owner, key, refresh],
  );

  const withdraw = useCallback(async () => {
    if (!owner || !key) return null;
    return run("sending SOL back", async () => {
      new PublicKey(key.authority); // sanity: a real address
      const r = await sweepGasToOwner(key, keypairFrom(key));
      if (!r.signature) throw new Error("The trade key has nothing to send back.");
      logActivity({ owner, kind: "withdraw", route: "passkey", amount: r.sol, txs: [{ label: "trade key to wallet", hash: r.signature }] });
      setTimeout(() => void refresh(), 2500);
      return r.signature;
    });
  }, [owner, key, refresh]);

  const value = useMemo<SolanaWallet>(
    () => ({
      hasWallet,
      walletName,
      owner,
      key,
      ownerSol,
      keySol,
      collateral,
      ordersLeft: keySol == null ? 0 : phxOrdersLeft(keySol),
      busy,
      error,
      connect,
      disconnect,
      approve,
      lastError: () => errorRef.current,
      topUp,
      withdraw,
      refresh,
      backupText: () => (key ? phoenixBackupText(key) : null),
      markBackedUp: () => {
        if (key) setKey(repinPhoenixKey(key, { backedUp: true }));
      },
      restore: (text: string) => {
        try {
          const k = importPhoenixBackup(text);
          setKey(k);
          setError("");
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
        }
      },
    }),
    [hasWallet, walletName, owner, key, ownerSol, keySol, collateral, busy, error, connect, disconnect, approve, topUp, withdraw, refresh],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSolana(): SolanaWallet {
  const v = useContext(Ctx);
  if (!v) throw new Error("useSolana outside SolanaProvider");
  return v;
}
