/**
 * Phoenix order core · the Rise SDK client + on-chain order placement.
 *
 * Carried over from the author's earlier Hyperider app (src/lib/phoenix/rise.ts).
 * Orders are signed by a trade-only Keypair (auto-sign, no wallet popup) so a
 * game can fire one order per lane change. The Rise SDK builds the Solana
 * instruction; we wrap it in a Transaction, sign with the trade key (the
 * owner's delegated position authority), and submit it to the RPC.
 *
 * Phoenix calls used:
 *   client.ixs.buildDelegateTrader       one-time: owner makes the trade key its position authority
 *   client.orderPackets.buildMarketOrderPacket + client.ixs.buildPlaceMarketOrder
 *                                        one IOC market order per lane change (with a price limit)
 *   getPhoenixTraderSubaccountAddress + getTraderDecoder
 *                                        read the real position from the trader account on chain
 */
import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { Buffer } from "buffer";
import { phxGet, PHOENIX } from "./config";
import { b58encode } from "./b58";

/** How much SOL to seed the trade key with per top-up. Small so it fits a
 *  light SOL balance; ~0.008 covers dozens of orders. Top up again anytime. */
export const GAS_SEED_SOL = 0.008;

// microLamports-per-CU × CU-limit = the priority tip.
// THE CAP WAS TOO TIGHT (2026-10-12): real Phoenix orders on mainnet burn
// 210k–545k compute units (read from landed ETH/SOL fills), ~920k when the
// program re-activates a trader. A 200k cap ended those orders mid-run
// ("exceeded CUs meter"), whatever the rider's balance. Solana charges the
// signature fee, not the cap, so the full 1.4M only lifts the priority tip
// to 700 lamports (≈ 0.0000007 SOL).
const CU_LIMIT = 1_400_000;
const CU_PRICE_MICROLAMPORTS = 500; // ~0.0001 SOL max priority at full CU use
/** what ONE order costs the trade key in SOL · the 5,000-lamport signature
 *  fee plus the priority tip at full CU (2026-10-12: the app called 0.0047
 *  SOL "too low to trade" · it pays for ~650 orders) */
export const PHX_SOL_PER_ORDER = (5000 + (CU_LIMIT * CU_PRICE_MICROLAMPORTS) / 1e6) / 1e9;
/** Solana will not leave a wallet between 0 and its rent minimum · kept back */
export const PHX_SOL_RESERVE = 0.00089;
/** how many orders the fuel pays for */
export const phxOrdersLeft = (sol: number) => Math.max(0, Math.floor((sol - PHX_SOL_RESERVE) / PHX_SOL_PER_ORDER));

export type Side = "long" | "short";

export interface PhoenixOrder {
  symbol: string;
  side: Side;
  baseSize: number;
  /** worst price the IOC may fill at (slippage cap) */
  priceLimitUsd?: number;
  /** a close: may only shrink the position, never open the other way */
  reduceOnly?: boolean;
  type: "market";
  authority: string; // the funded Phoenix trader (owner)
}

export interface PhoenixAck {
  /** "unknown": a transaction was sent and its outcome could not be
   *  established in time · it may still land (never re-sent blind) */
  status: "submitted" | "rejected" | "unknown";
  signature?: string;
  error?: string;
}

/** A signed transaction whose confirmation was lost (timeout, dropped
 *  connection): may a NEW one be signed? (2026-10-10 sweep)
 *   · it LANDED (confirmed/finalized, no error) → "sent" · never sign again
 *   · it landed and FAILED → "resign" · nothing was placed
 *   · not seen, and its blockhash can no longer land → "resign"
 *   · otherwise → "wait" · it may still land, and a second signature would be
 *     a second order */
export function phoenixShouldResign(
  status: { err: unknown; confirmationStatus?: string | null; confirmations?: number | null } | null | undefined,
  blockhashExpired: boolean | null,
): "sent" | "resign" | "wait" {
  if (status) {
    if (status.err) return "resign";
    const cs = status.confirmationStatus;
    if (cs === "confirmed" || cs === "finalized") return "sent";
    if (cs == null && status.confirmations === null) return "sent"; // rooted (older RPCs)
    return "wait"; // "processed" · a minority fork can still drop it
  }
  return blockhashExpired === true ? "resign" : "wait";
}

/** the whole send, re-signs included, stays inside this · the desk's truth
 *  layer stops waiting on an order call at 45 s */
const SEND_BUDGET_MS = 38_000;
const CONFIRM_TIMEOUT_MS = 20_000;
/** a preflight refusal or a rate limit means the transaction was NOT forwarded */
const NOT_FORWARDED = /simulation failed|transaction simulation|preflight|429|too many requests/i;

// ─── Rise client singleton (bound to our builder authority) ───────
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _client: any | null = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let _mod: any | null = null; // cached module ref (for the Side enum + helpers)
let _initError: string | null = null;
/* NOT FOREVER (2026-10-12) · one failed start (Phoenix throttling its
   exchange snapshot) used to leave the client "not ready" until the page was
   reloaded: every order, Turbo included, refused for the rest of the ride. */
let _initErrorAt = 0;
const INIT_RETRY_MS = 10_000;

/** This SDK version keys markets by the BARE uppercase asset ("ETH", "SOL"), *  confirmed against the live exchange metadata. (The "-PERP" suffix in some
 *  portal examples is a different SDK version and errors with "unknown market".) */
export const sdkSymbol = (asset: string) => asset.toUpperCase();

async function getClient() {
  if (_client) return _client;
  if (_initError && Date.now() - _initErrorAt < INIT_RETRY_MS) return null;
  _initError = null;
  if (typeof window === "undefined") return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rise = (await import("@ellipsis-labs/rise")) as any;
    _mod = rise;
    const create = rise.createPhoenixClient ?? rise.default?.createPhoenixClient;
    if (typeof create !== "function") {
      _initError = "createPhoenixClient not found in @ellipsis-labs/rise";
      _initErrorAt = Date.now();
      return null;
    }
    _client = create({
      apiUrl: PHOENIX.apiUrl,
      rpcUrl: PHOENIX.rpcUrl,
      pdaCache: { maxEntries: 1024 },
      exchangeMetadata: { stream: false },
    });
    // exchange metadata must be loaded before building order packets
    if (_client?.exchange?.ready) {
      await _client.exchange.ready();
    }
    return _client;
  } catch (e) {
    _initError = e instanceof Error ? e.message : String(e);
    _initErrorAt = Date.now();
    return null;
  }
}

export async function phoenixReady() {
  return !!(await getClient());
}

/** Translate raw Solana/Phoenix errors into plain, actionable guidance so a
 *  player knows exactly what to do (top up gas / re-delegate) instead of seeing
 *  cryptic chain errors. */
export function friendlyPhoenixError(raw: string): string {
  const m = raw.toLowerCase();
  if (/no record of a prior credit|insufficient.*fee|insufficient lamports|debit an account/.test(m))
    return "The trade key is out of SOL for fees. Top it up in Money.";
  if (/incorrect ?authority|not.*position authority|unauthorized/.test(m))
    return "Trading access is not active yet. Open Money and approve the trade key (one wallet signature).";
  if (/blockhash not found|block height exceeded/.test(m))
    return "Network hiccup on Solana, try again in a moment.";
  // the program's own log, read in a simulation (2026-10-12): GOLD, SILVER,
  // oil and a few others take only isolated-margin accounts. It has nothing
  // to do with the rider's balance and must never read as "not enough money".
  if (/isolated-only markets reject/.test(m))
    return "Phoenix takes only isolated-margin orders on this market. Pick SOL, BTC, ETH or HYPE.";
  if (/exceeded cus meter|computational budget exceeded|programfailedtocomplete/.test(m))
    return "Phoenix ran out of compute on this order (Solana network limit) · it tries again by itself.";
  if (/insufficient.*collateral|not enough.*margin/.test(m))
    return "Not enough USDC on Phoenix for this clip. Deposit on phoenix.trade or lower the clip.";
  return raw;
}

// Convert a Rise SDK (@solana/kit) instruction to a web3.js
// TransactionInstruction. Kit encodes account roles as a numeric AccountRole
// (READONLY=0, WRITABLE=1, READONLY_SIGNER=2, WRITABLE_SIGNER=3): bit 0 =
// writable, bit 1 = signer. Older/REST shapes may use booleans or strings, so
// handle all three (defaulting the wrong way here marks accounts readonly and
// the program fails with "Account is readonly but should be writable").
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toWeb3Ix(riseIx: any): TransactionInstruction {
  const programId = new PublicKey(riseIx.programAddress ?? riseIx.programId);
  const keys = (
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    riseIx.accounts as Array<any>
  ).map((k) => {
    const role = k.role;
    let isSigner: boolean;
    let isWritable: boolean;
    if (typeof role === "number") {
      isWritable = (role & 0b01) !== 0;
      isSigner = (role & 0b10) !== 0;
    } else {
      const r = typeof role === "string" ? role.toLowerCase() : "";
      isSigner = !!k.isSigner || r.includes("signer");
      isWritable = !!k.isWritable || r.includes("writable") || r.includes("readwrite");
    }
    return { pubkey: new PublicKey(k.address ?? k.pubkey ?? ""), isSigner, isWritable };
  });
  return new TransactionInstruction({ programId, keys, data: Buffer.from(riseIx.data) });
}

let _conn: Connection | null = null;
function conn() {
  if (!_conn) _conn = new Connection(PHOENIX.rpcUrl, "confirmed");
  return _conn;
}

/** Build the one-time DELEGATION transaction (position-authority model): set the
 *  owner's trader account position authority to our delegate key. Returns a
 *  base64 transaction for the OWNER's wallet (Phantom) to sign + send. The
 *  delegate can then place/cancel orders but NOT withdraw (owner keeps that),
 *  and the owner can revoke by re-delegating to themselves. */
export async function buildDelegationTx(
  owner: string,
  delegatePubkey: string,
  includeSeed = true): Promise<string | null> {
  const client = await getClient();
  if (!client) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const c = client as any;
    const riseIx = await c.ixs.buildDelegateTrader({
      traderWallet: owner,
      traderPdaIndex: 0,
      traderSubaccountIndex: 0,
      newPositionAuthority: delegatePubkey,
    });
    const connection = conn();
    // Optionally bundle a small SOL seed into the SAME signature so the one
    // Phantom approval both delegates AND fills the gas tank (skipped on
    // re-delegation when the key already holds gas / the owner is low).
    const tx = new Transaction();
    if (includeSeed) {
      tx.add(
        SystemProgram.transfer({
          fromPubkey: new PublicKey(owner),
          toPubkey: new PublicKey(delegatePubkey),
          lamports: Math.round(GAS_SEED_SOL * LAMPORTS_PER_SOL),
        }));
    }
    tx.add(toWeb3Ix(riseIx));
    tx.feePayer = new PublicKey(owner);
    const { blockhash } = await connection.getLatestBlockhash("confirmed");
    tx.recentBlockhash = blockhash;
    // owner signs in the wallet; return unsigned wire bytes as base64
    return tx.serialize({ requireAllSignatures: false }).toString("base64");
  } catch (e) {
    _initError = e instanceof Error ? e.message : String(e);
    _initErrorAt = Date.now();
    return null;
  }
}

/** Dry-run the approval. Returns a plain reason if it would fail, else "". */
export async function approvalProblem(txBase64: string): Promise<string> {
  try {
    const tx = Transaction.from(Buffer.from(txBase64, "base64"));
    const sim = await conn().simulateTransaction(tx);
    if (!sim.value.err) return "";
    const log = `${JSON.stringify(sim.value.err)} ${(sim.value.logs ?? []).join(" ")}`.toLowerCase();
    if (/insufficient lamports|insufficientfunds|debit an account|accountnotfound/.test(log))
      return "Your wallet needs a little SOL first: about 0.01 SOL covers the approval and the trade key's fees.";
    if (/uninitialized|account does not exist|accountownedbywrongprogram|invalid account owner|invalidaccountdata|illegalowner|incorrectprogramid/.test(log))
      return "This wallet has no Phoenix account yet. Open phoenix.trade, connect this wallet, deposit a little USDC, then approve here.";
    return `Solana rejected the approval in a dry run (${JSON.stringify(sim.value.err).slice(0, 80)}). Check this wallet has a Phoenix account and a little SOL.`;
  } catch {
    return ""; // a failed dry run must not block the wallet
  }
}

/** Build a one-tap gas TOP-UP: transfer SOL from the owner (Phantom) to the
 *  trade key. For already-delegated keys, or when the gas tank runs low. */
export async function buildGasTopUpTx(
  owner: string,
  delegatePubkey: string,
  sol = GAS_SEED_SOL): Promise<string | null> {
  try {
    const connection = conn();
    const tx = new Transaction().add(
      SystemProgram.transfer({
        fromPubkey: new PublicKey(owner),
        toPubkey: new PublicKey(delegatePubkey),
        lamports: Math.round(sol * LAMPORTS_PER_SOL),
      }));
    tx.feePayer = new PublicKey(owner);
    const { blockhash } = await connection.getLatestBlockhash("confirmed");
    tx.recentBlockhash = blockhash;
    return tx.serialize({ requireAllSignatures: false }).toString("base64");
  } catch (e) {
    _initError = e instanceof Error ? e.message : String(e);
    _initErrorAt = Date.now();
    return null;
  }
}

// ── On-chain position read ────────────────────────────────────────────────
// Phoenix's REST trader-state does NOT include positions, which made API-based
// closes silently no-op (szi always 0), opens then STACKED instead of closing.
// Read the truth from the trader PDA on-chain instead.
const _mktMeta: Record<
  string,
  { assetId: number; baseLotsDecimals: number; tickSizeInQuoteLotsPerBaseLot: number }
> = {};
async function marketMeta(symbol: string) {
  const key = symbol.toUpperCase();
  if (_mktMeta[key]) return _mktMeta[key];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const r = (await phxGet<any>(`/v1/view/market/${encodeURIComponent(key)}`, 600_000)) ?? {};
  const u = r?.market?.units ?? {};
  const m = {
    assetId: Number(r?.market?.assetId),
    baseLotsDecimals: Number(u.baseLotsDecimals ?? 4),
    tickSizeInQuoteLotsPerBaseLot: Number(u.tickSizeInQuoteLotsPerBaseLot ?? 100),
  };
  // an unread market is unknown · guessed lot sizes would place the wrong size
  if (!Number.isFinite(m.assetId) || !r?.market?.units) throw new Error(`Phoenix did not answer for ${key}'s market details · trying again`);
  _mktMeta[key] = m;
  return m;
}

export interface PhoenixOnChainPosition {
  /** signed base units (e.g. BTC) · >0 long, <0 short, 0 flat */
  baseUnits: number;
  /** approximate entry price (from virtual quote lots) */
  entryPx: number;
}

/** Every listed market's signed size from ONE read of the trader account
 *  (a ride's own-market money sets aside steps where another market moved). */
export async function fetchOnChainPositions(
  authority: string,
  symbols: readonly string[]): Promise<Record<string, number> | null> {
  const client = await getClient();
  if (!client || !_mod) return null;
  try {
    const pda = await _mod.getPhoenixTraderSubaccountAddress({
      authority,
      traderPdaIndex: 0,
      subaccountIndex: 0,
    });
    const info = await conn().getAccountInfo(new PublicKey(String(pda)), "confirmed");
    const out: Record<string, number> = {};
    for (const s of symbols) out[s] = 0;
    if (!info?.data) return out;
    const trader = _mod.getTraderDecoder().decode(new Uint8Array(info.data));
    const entries: Array<{ key: unknown; value: Record<string, unknown> }> =
      trader?.positions?.entries ?? [];
    for (const s of symbols) {
      const meta = await marketMeta(s).catch(() => null);
      if (!meta) return null; // an unknown market · cannot tell who moved
      const pos = entries.find((e) => Number(e.key) === meta.assetId);
      out[s] = pos ? Number(pos.value.baseLotPosition ?? 0) / 10 ** meta.baseLotsDecimals : 0;
    }
    return out;
  } catch {
    return null;
  }
}

/** Decode the trader PDA and return the REAL position for `symbol`. */
export async function fetchOnChainPosition(
  authority: string,
  symbol: string): Promise<PhoenixOnChainPosition | null> {
  const client = await getClient();
  if (!client || !_mod) return null;
  try {
    const meta = await marketMeta(symbol);
    const pda = await _mod.getPhoenixTraderSubaccountAddress({
      authority,
      traderPdaIndex: 0,
      subaccountIndex: 0,
    });
    const connection = conn();
    const info = await connection.getAccountInfo(new PublicKey(String(pda)), "confirmed");
    if (!info?.data) return { baseUnits: 0, entryPx: 0 };
    const trader = _mod.getTraderDecoder().decode(new Uint8Array(info.data));
    const entries: Array<{ key: unknown; value: Record<string, unknown> }> =
      trader?.positions?.entries ?? [];
    const pos = entries.find((e) => Number(e.key) === meta.assetId);
    if (!pos) return { baseUnits: 0, entryPx: 0 };
    const lots = Number(pos.value.baseLotPosition ?? 0);
    const vq = Number(pos.value.virtualQuoteLotPosition ?? 0);
    const baseUnits = lots / 10 ** meta.baseLotsDecimals;
    const entryPx = lots !== 0 ? Math.abs((vq * 1e-6) / baseUnits) : 0;
    return { baseUnits, entryPx };
  } catch {
    return null;
  }
}

/** Follow a signature whose confirmation was lost until it is settled or
 *  `untilMs` passes · its status (with history), then its blockhash's life. */
async function resolvePrior(
  connection: Connection,
  sig: string,
  lastValidBlockHeight: number,
  untilMs: number,
): Promise<{ verdict: "sent" | "resign" | "wait"; err?: unknown }> {
  for (;;) {
    let st: { err: unknown; confirmationStatus?: string | null; confirmations?: number | null } | null = null;
    let read = false;
    try {
      st = (await connection.getSignatureStatuses([sig], { searchTransactionHistory: true }))?.value?.[0] ?? null;
      read = true;
    } catch {
      /* unreadable · wait and ask again */
    }
    let expired: boolean | null = null;
    if (read && !st) {
      try {
        expired = (await connection.getBlockHeight("confirmed")) > lastValidBlockHeight;
      } catch {
        expired = null;
      }
      if (expired) {
        // one last look · it may have landed in the last valid block
        try {
          st = (await connection.getSignatureStatuses([sig], { searchTransactionHistory: true }))?.value?.[0] ?? null;
        } catch {
          expired = null;
        }
      }
    }
    const verdict = read ? phoenixShouldResign(st, expired) : "wait";
    if (verdict !== "wait") return { verdict, err: st?.err };
    if (Date.now() >= untilMs) return { verdict: "wait" };
    await new Promise((r) => setTimeout(r, 1500));
  }
}

/** Sign + submit a Rise instruction with compute-budget caps, fresh-blockhash
 *  retries, and STRICT success checking. Shared by taker, maker and cancel.
 *
 *  ONE ORDER, NEVER TWO (2026-10-10 sweep). This used to sign a NEW
 *  transaction whenever a send or confirm failed "transiently" — including
 *  its own 20 s confirm timeout — while the first one could still land: two
 *  orders for one call. A new signature now follows only when the previous
 *  one provably did not place anything: nothing was sent, the RPC refused it
 *  at preflight / rate limit, it landed with an error, or its blockhash
 *  expired unseen. A landed one is "submitted"; one still undecided when the
 *  time is up is "unknown" · the position decides. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function sendSigned(riseIx: any, signer: Keypair): Promise<PhoenixAck> {
  const connection = conn();
  const ixs = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: CU_LIMIT }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: CU_PRICE_MICROLAMPORTS }),
    toWeb3Ix(riseIx),
  ];
  const started = Date.now();
  const deadline = started + SEND_BUDGET_MS;
  let lastErr = "";
  for (let attempt = 0; attempt < 4; attempt++) {
    // a new signature only when there is still time to watch it confirm
    if (attempt > 0 && Date.now() + CONFIRM_TIMEOUT_MS > deadline) break;
    let sig: string | null = null;
    let lastValidBlockHeight = 0;
    // prep: nothing left this machine · send: it may have · confirm: it did
    let phase: "prep" | "send" | "confirm" = "prep";
    try {
      const tx = new Transaction();
      ixs.forEach((ix) => tx.add(ix));
      tx.feePayer = signer.publicKey;
      // FRESH "confirmed" blockhash (~60-80s validity), NOT "finalized"
      // (~15-30s stale → confirm times out → minutes of retries).
      const latest = await connection.getLatestBlockhash("confirmed");
      lastValidBlockHeight = latest.lastValidBlockHeight;
      tx.recentBlockhash = latest.blockhash;
      tx.sign(signer); // auto-sign · no popup
      // the signature is known BEFORE it is sent · it is how a lost answer is followed up
      sig = tx.signature ? b58encode(new Uint8Array(tx.signature)) : null;
      phase = "send";
      // preflight ON: a doomed order is rejected before it lands (no wasted gas).
      const sent = await connection.sendRawTransaction(tx.serialize(), {
        skipPreflight: false,
        maxRetries: 3,
      });
      sig = sent || sig;
      phase = "confirm";
      const conf = (await Promise.race([
        connection.confirmTransaction({ signature: sent, blockhash: latest.blockhash, lastValidBlockHeight }, "confirmed"),
        new Promise((_, rej) => setTimeout(() => rej(new Error("confirm timed out")), CONFIRM_TIMEOUT_MS)),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ])) as any;
      // CRITICAL: a tx can LAND in a block but FAIL, inspect err, or rejected
      // orders get counted as real fills (the phantom-volume bug).
      const err = conf?.value?.err;
      if (err) return { status: "rejected", error: friendlyPhoenixError(JSON.stringify(err)) };
      return { status: "submitted", signature: sent };
    } catch (e) {
      lastErr = e instanceof Error ? e.message : String(e);
      const transient =
        /blockhash not found|block height exceeded|not found|timed out|failed to fetch|429|rate/i.test(lastErr);
      // a refusal from the send itself (preflight, rate limit) was never forwarded;
      // anything after the RPC took it, or a send that lost its answer, may land
      const mayLand = !!sig && (phase === "confirm" || (phase === "send" && !NOT_FORWARDED.test(lastErr)));
      if (mayLand && sig) {
        // it may be on its way · settle THIS signature before anything else is signed
        const prior = await resolvePrior(connection, sig, lastValidBlockHeight, Math.min(deadline, Date.now() + 12_000));
        if (prior.verdict === "sent") return { status: "submitted", signature: sig };
        if (prior.verdict === "wait") {
          return { status: "unknown", signature: sig, error: `Phoenix order sent but not confirmed (${friendlyPhoenixError(lastErr)}) · it may still land` };
        }
        // provably nothing placed · it failed on chain, or expired unseen
        if (prior.err) lastErr = JSON.stringify(prior.err);
        await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
        continue;
      }
      if (!transient) return { status: "rejected", error: friendlyPhoenixError(lastErr) };
      await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
    }
  }
  return { status: "rejected", error: friendlyPhoenixError(lastErr || "submit failed after retries") };
}

/** Place a MARKET (taker) order on Phoenix, auto-signed by the delegate keypair.
 *  The keypair pays gas (feePayer) and signs as the owner's POSITION AUTHORITY, *  this only lands once the owner has delegated (see buildDelegationTx). */
/** Build the Rise instruction for one IOC market order (shared by the live
 *  send and the no-send preview). */
async function buildMarketIx(req: PhoenixOrder, positionAuthority: string) {
  const client = await getClient();
  if (!client) throw new Error(_initError ?? "Phoenix client not ready");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const c = client as any;
  const Side = _mod?.Side ?? { Bid: 0, Ask: 1 };
  const side = req.side === "long" ? Side.Bid : Side.Ask;
  const symbol = sdkSymbol(req.symbol);
  const reduce = req.reduceOnly ? _mod?.OrderFlags?.ReduceOnly : undefined;
  const packet = await c.orderPackets.buildMarketOrderPacket({
    symbol,
    side,
    baseUnits: String(Number(req.baseSize.toFixed(8))),
    ...(req.priceLimitUsd ? { priceLimitUsd: String(Number(req.priceLimitUsd.toPrecision(8))) } : {}),
    ...(reduce !== undefined ? { orderFlags: reduce } : {}),
  });
  return c.ixs.buildPlaceMarketOrder({
    authority: req.authority, // owner's trader account
    positionAuthority, // the trade key signs as the delegated position authority
    symbol,
    orderPacket: packet,
    traderPdaIndex: 0,
    traderSubaccountIndex: 0,
  });
}

/** Place one MARKET (IOC) order on Phoenix, auto-signed by the trade key.
 *  The trade key pays the Solana fee and signs as the owner's position
 *  authority, so this lands only after the owner has delegated (buildDelegationTx). */
export async function placeOrder(req: PhoenixOrder, signer: Keypair): Promise<PhoenixAck> {
  try {
    const riseIx = await buildMarketIx(req, signer.publicKey.toBase58());
    return await sendSigned(riseIx, signer);
  } catch (e) {
    return { status: "rejected", error: friendlyPhoenixError(e instanceof Error ? e.message : String(e)) };
  }
}

/** VERIFY WITHOUT TRADING · build (never sign, never send) the exact
 *  transaction a lane change would send, so anyone can inspect it. Returns
 *  the program id, the account list, the data length and the base64 wire
 *  bytes of the unsigned transaction. */
export async function previewOrderTx(req: PhoenixOrder, positionAuthority: string) {
  const riseIx = await buildMarketIx(req, positionAuthority);
  const ix = toWeb3Ix(riseIx);
  const tx = new Transaction().add(
    ComputeBudgetProgram.setComputeUnitLimit({ units: CU_LIMIT }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: CU_PRICE_MICROLAMPORTS }),
    ix,
  );
  tx.feePayer = new PublicKey(positionAuthority);
  tx.recentBlockhash = "11111111111111111111111111111111"; // placeholder: never sent
  return {
    programId: ix.programId.toBase58(),
    accounts: ix.keys.map((k) => ({ pubkey: k.pubkey.toBase58(), signer: k.isSigner, writable: k.isWritable })),
    dataBytes: ix.data.length,
    unsignedTxBase64: tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64"),
  };
}

/** SEND THE FEE SOL HOME · empties the trade key back to the owner's wallet
 *  (2026-10-12). Signed by the trade key itself (it holds the SOL); the owner
 *  needs no signature. Leaves nothing behind but the network fee. */
export async function sweepGasToOwner(k: { pubkey: string; authority: string }, signer: Keypair): Promise<{ sol: number; signature: string | null }> {
  const connection = conn();
  const from = new PublicKey(k.pubkey);
  const lamports = await connection.getBalance(from, "confirmed");
  const FEE = 5000;
  if (lamports <= FEE) return { sol: 0, signature: null };
  const tx = new Transaction().add(SystemProgram.transfer({ fromPubkey: from, toPubkey: new PublicKey(k.authority), lamports: lamports - FEE }));
  tx.feePayer = from;
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash;
  tx.sign(signer);
  const signature = await connection.sendRawTransaction(tx.serialize());
  await connection.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, "confirmed");
  return { sol: (lamports - FEE) / LAMPORTS_PER_SOL, signature };
}
