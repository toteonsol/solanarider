/**
 * Phoenix trade-only Solana signer · the "agent key" for Solana.
 *
 * Phoenix orders are on-chain Solana transactions that must be signed. A wallet
 * popup per order would make the game unplayable, so we use a dedicated Solana
 * Keypair (generated in-browser, stored client-side) that auto-signs each order
 *, the Solana equivalent of the trade-only keys we use on Perpl/Lighter. The
 * user delegates trading to this key on Phoenix once (delegated permission), and
 * it can place capped orders but is NOT their main wallet.
 *
 * Stored per owner-wallet in localStorage. Trade-only: it can only sign the
 * Phoenix order/close instructions it's delegated for.
 */
import { Keypair } from "@solana/web3.js";

export interface PhoenixKey {
  /** base58 secret (64-byte) · trade-only Solana keypair */
  secret: string;
  pubkey: string;
  /** the owner Phoenix trader authority this key is delegated to trade for */
  authority: string;
  /** true once the owner has signed the on-chain position-authority grant */
  delegated?: boolean;
  /** the rider confirmed they saved the backup text somewhere safe */
  backedUp?: boolean;
}

/** Mark the stored key as delegated (after the owner signs the grant). */
export function markPhoenixDelegated(owner: string) {
  const k = loadPhoenixKey(owner);
  if (k) savePhoenixKey(owner, { ...k, delegated: true });
}

const KEY = (owner: string) => `sr-phoenix-key-${owner.toLowerCase()}`;

/** base58 encode/decode without a dep · Keypair gives us the bytes. */
function toB58(bytes: Uint8Array): string {
  // btoa over the raw bytes is enough for round-tripping in localStorage; we
  // keep it simple and reversible (not human-facing).
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}
function fromB58(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Find an EXISTING trade key by the Solana authority it was delegated to,
 *  regardless of which app-account slot stored it. A hard refresh used to miss
 *  the stored key and mint a brand-new one, which then needed re-delegating
 *  AND re-funding with SOL, stranding gas in the abandoned key. Scanning by
 *  authority makes the key stable across refreshes and sessions. */
export function findPhoenixKeyByAuthority(authority: string): { key: PhoenixKey; slot: string } | null {
  if (typeof window === "undefined" || !authority) return null;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const slot = localStorage.key(i);
      if (!slot || !slot.startsWith("sr-phoenix-key-")) continue;
      const raw = localStorage.getItem(slot);
      if (!raw) continue;
      const k = JSON.parse(raw) as PhoenixKey;
      if (k?.authority === authority && k?.secret) return { key: k, slot };
    }
  } catch {
    /* ignore */
  }
  return null;
}

export function loadPhoenixKey(owner: string): PhoenixKey | null {
  if (typeof window === "undefined" || !owner) return null;
  try {
    const raw = localStorage.getItem(KEY(owner));
    return raw ? (JSON.parse(raw) as PhoenixKey) : null;
  } catch {
    return null;
  }
}

/** Load ANY stored Phoenix trade key (first valid slot). Phoenix is Solana-
 *  native and keyed by the Solana owner, there is one delegate key per browser,
 *  so we can find it WITHOUT the EVM/Privy address. Also finds legacy keys that
 *  were slotted under an EVM address, so no migration is needed. */
export function loadAnyPhoenixKey(): PhoenixKey | null {
  if (typeof window === "undefined") return null;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const slot = localStorage.key(i);
      if (!slot || !slot.startsWith("sr-phoenix-key-")) continue;
      const raw = localStorage.getItem(slot);
      if (!raw) continue;
      const k = JSON.parse(raw) as PhoenixKey;
      if (k?.secret && k?.authority) return k;
    }
  } catch {
    /* ignore */
  }
  return null;
}

export function savePhoenixKey(owner: string, k: PhoenixKey) {
  try {
    localStorage.setItem(KEY(owner), JSON.stringify(k));
  } catch {
    /* quota */
  }
}

export function clearPhoenixKey(owner: string) {
  try {
    localStorage.removeItem(KEY(owner));
  } catch {
    /* ignore */
  }
}

/** Remove EVERY stored Phoenix trade key (any slot). For an explicit
 *  disconnect/reset, the trade-only key is safe to keep across sessions, so
 *  only wipe it when the user wants a clean slate (re-delegate + re-fund gas). */
export function clearAllPhoenixKeys() {
  if (typeof window === "undefined") return;
  try {
    const slots: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const s = localStorage.key(i);
      if (s && s.startsWith("sr-phoenix-key-")) slots.push(s);
    }
    for (const s of slots) localStorage.removeItem(s);
  } catch {
    /* ignore */
  }
}

/** Generate a fresh trade-only keypair delegated to `authority` (the owner's
 *  funded Phoenix trader). Persisted so the same key is reused across sessions. */
export function createPhoenixKey(owner: string, authority: string): PhoenixKey {
  const kp = Keypair.generate();
  const k: PhoenixKey = { secret: toB58(kp.secretKey), pubkey: kp.publicKey.toBase58(), authority };
  savePhoenixKey(owner, k);
  return k;
}

/** Rehydrate a Keypair from a stored PhoenixKey for signing. */
export function keypairFrom(k: PhoenixKey): Keypair {
  return Keypair.fromSecretKey(fromB58(k.secret));
}

/* ── BACKUP · RESTORE (2026-10-12) ──────────────────────────────────────────
   The trade key lives in this browser only. It never holds the rider's USDC
   or positions (those sit in their Phantom wallet's Phoenix account), only
   the little SOL that pays each order's Solana fee. Clearing the browser
   would lose that SOL, and the delegation would need signing again. So the
   rider can copy one line, keep it somewhere safe, and paste it back. */
const BACKUP_TAG = "solana-rider-trade-key:v1";

export function phoenixBackupText(k: PhoenixKey): string {
  return `${BACKUP_TAG}:${k.authority}:${k.secret}`;
}

/** restore a key from its backup line · checks the secret really is that key */
export function importPhoenixBackup(text: string): PhoenixKey {
  const parts = text.trim().split(":");
  if (parts.length < 4 || `${parts[0]}:${parts[1]}` !== BACKUP_TAG) throw new Error("that is not a Solana Rider trade key backup line");
  const authority = parts[2];
  const secret = parts.slice(3).join(":");
  const kp = Keypair.fromSecretKey(fromB58(secret));
  const k: PhoenixKey = { secret, pubkey: kp.publicKey.toBase58(), authority, delegated: true, backedUp: true };
  savePhoenixKey(authority, k);
  return k;
}

/** keep the key under its OWNER's slot (old keys sit under an EVM address) */
export function repinPhoenixKey(k: PhoenixKey, patch: Partial<PhoenixKey> = {}): PhoenixKey {
  const next = { ...k, ...patch };
  savePhoenixKey(k.authority, next);
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const slot = localStorage.key(i);
      if (!slot || !slot.startsWith("sr-phoenix-key-") || slot === `sr-phoenix-key-${k.authority.toLowerCase()}`) continue;
      const v = JSON.parse(localStorage.getItem(slot) ?? "null") as PhoenixKey | null;
      if (v?.pubkey === k.pubkey) localStorage.removeItem(slot);
    }
  } catch {
    /* best effort */
  }
  return next;
}
