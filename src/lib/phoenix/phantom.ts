/**
 * Phantom / Solflare connector (from the Hyperider app) · the OWNER side of Phoenix delegation.
 *
 * The owner (their funded Phoenix wallet) signs ONE on-chain grant that makes
 * our trade-only delegate key the position authority. We use the injected
 * provider directly (window.phantom.solana / window.solflare) rather than the
 * full wallet-adapter stack, one connect + one signAndSendTransaction is all
 * we need, and it keeps the bundle lean.
 */
import { Connection, Transaction } from "@solana/web3.js";
import { Buffer } from "buffer";
import { PHOENIX } from "./config";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type SolProvider = any;

/** Find an injected Solana wallet (Phantom preferred, Solflare fallback). */
export function getSolanaProvider(): SolProvider | null {
  if (typeof window === "undefined") return null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const w = window as any;
  return w.phantom?.solana ?? (w.solana?.isPhantom ? w.solana : null) ?? w.solflare ?? null;
}

export function hasSolanaWallet(): boolean {
  return !!getSolanaProvider();
}

/** Connect and return the owner's base58 pubkey. Throws if no wallet / declined. */
export async function connectOwner(): Promise<string> {
  const p = getSolanaProvider();
  if (!p) throw new Error("No Solana wallet found. Install Phantom or Solflare.");
  const res = await p.connect();
  const pk = res?.publicKey ?? p.publicKey;
  if (!pk) throw new Error("Wallet did not return a public key");
  return typeof pk === "string" ? pk : pk.toBase58();
}

/** Disconnect the injected Solana wallet session (best-effort · not all
 *  providers implement it). Lets the user reset a stuck connection without
 *  clearing browser cache. */
export async function disconnectOwner(): Promise<void> {
  const p = getSolanaProvider();
  try {
    await p?.disconnect?.();
  } catch {
    /* ignore, provider may not support it */
  }
}

/** Have the owner's wallet sign an arbitrary message (Ed25519 over the bytes,
 *  shown to the user as text). N1 authorises a session key this way: the
 *  wallet signs the hex of the action bytes, once. Phantom and Solflare both
 *  expose `signMessage(bytes, "utf8")` and return `{ signature }` or the raw
 *  64-byte signature depending on version; both shapes are handled. */
export async function ownerSignMessage(message: Uint8Array): Promise<Uint8Array> {
  const p = getSolanaProvider();
  if (!p) throw new Error("No Solana wallet found");
  if (typeof p.signMessage !== "function") throw new Error("This wallet cannot sign messages · use Phantom or Solflare.");
  const out = await p.signMessage(message, "utf8");
  const sig: unknown = out?.signature ?? out;
  if (sig instanceof Uint8Array) return sig;
  if (Array.isArray(sig)) return Uint8Array.from(sig as number[]);
  if (sig && typeof sig === "object" && "data" in (sig as object)) return Uint8Array.from((sig as { data: number[] }).data);
  throw new Error("Wallet returned an unreadable signature");
}

/** Have the owner's wallet sign + send a base64 transaction. Returns signature. */
export async function ownerSignAndSend(txBase64: string): Promise<string> {
  const p = getSolanaProvider();
  if (!p) throw new Error("No Solana wallet found");
  const tx = Transaction.from(Buffer.from(txBase64, "base64"));
  // Phantom/Solflare both expose signAndSendTransaction; fall back to sign+send.
  if (typeof p.signAndSendTransaction === "function") {
    const out = await p.signAndSendTransaction(tx);
    return out?.signature ?? out;
  }
  const signed = await p.signTransaction(tx);
  const conn = new Connection(PHOENIX.rpcUrl, "confirmed");
  const sig = await conn.sendRawTransaction(signed.serialize());
  await conn.confirmTransaction(sig, "confirmed");
  return sig;
}
