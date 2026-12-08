/**
 * Phoenix (phoenix.trade) venue config · a Solana on-chain perpetual order
 * book by Ellipsis Labs, traded through the Rise SDK (@ellipsis-labs/rise).
 *
 * Orders are real Solana transactions: the Rise SDK builds the instruction,
 * the trade key signs it and an RPC lands it. Reads (order book, candles,
 * funding, trader state) are plain HTTP on Phoenix's public API with CORS
 * open, and live market data comes from Phoenix's public websocket, so no
 * relay or proxy is needed.
 *
 * Adapted from the author's earlier Hyperider app (src/lib/phoenix/config.ts).
 */
export const PHOENIX = {
  apiUrl: process.env.NEXT_PUBLIC_PHOENIX_API_URL || "https://perp-api.phoenix.trade",
  wsUrl: process.env.NEXT_PUBLIC_PHOENIX_WS_URL || "wss://perp-api.phoenix.trade/v1/ws",
  // A real RPC is strongly advised for live rides (the public mainnet RPC
  // rate-limits hard). Practice needs no RPC at all.
  rpcUrl: process.env.NEXT_PUBLIC_SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com",
  appUrl: "https://phoenix.trade",
} as const;

/** Markets a ride can pick. SOL first: this is the Solana edition. */
export const PHOENIX_ASSETS = ["SOL", "BTC", "ETH", "HYPE"] as const;

/** Phoenix fees in bps (taker crosses the spread, every lane change is a taker IOC). */
export const PHOENIX_TAKER_BPS = 3.5;
export const PHOENIX_MAKER_BPS = 0.5;

export interface PhoenixMarket {
  /** Phoenix asset id (from /v1/view/exchange/markets when read) */
  id: number;
  /** "SOL", "BTC", ... (the bare symbol the Rise SDK and the API both use) */
  name: string;
  makerFeeBps: number;
  takerFeeBps: number;
  bid: number;
  ask: number;
  mid: number;
  /** last hourly funding rate as a fraction (+ = longs pay shorts) */
  fundingHourly: number;
}

/* ONE READER FOR PHOENIX'S API. Phoenix answers "rate_limited" after a
   handful of quick requests. One request per path at a time, a short reuse
   window per kind of read, a pause for the whole API after a refusal, and the
   last good answer (up to 15 s old) instead of nothing. */
const _phx = new Map<string, { at: number; body: unknown }>();
const _phxInFlight = new Map<string, Promise<unknown>>();
let _phxPauseUntil = 0;
let _phxPauseMs = 0;
const PHX_STALE_MS = 15_000;
export async function phxGet<T = unknown>(path: string, reuseMs: number): Promise<T | null> {
  const hit = _phx.get(path);
  const t = Date.now();
  if (hit && t - hit.at < reuseMs) return hit.body as T;
  const stale = () => (hit && t - hit.at < PHX_STALE_MS ? (hit.body as T) : null);
  if (t < _phxPauseUntil) return stale();
  const running = _phxInFlight.get(path);
  if (running) return ((await running) as T | null) ?? stale();
  const p = (async () => {
    try {
      const res = await fetch(`${PHOENIX.apiUrl}${path}`, { headers: { accept: "application/json" } });
      if (res.status === 429 || res.status === 503) {
        _phxPauseMs = Math.min(10_000, _phxPauseMs ? _phxPauseMs * 2 : 1_500);
        _phxPauseUntil = Date.now() + _phxPauseMs;
        return null;
      }
      if (!res.ok) return null;
      const body = await res.json();
      _phxPauseMs = 0;
      _phx.set(path, { at: Date.now(), body });
      return body;
    } catch {
      return null;
    } finally {
      _phxInFlight.delete(path);
    }
  })();
  _phxInFlight.set(path, p);
  return ((await p) as T | null) ?? stale();
}

type Lvl = [number, number];
interface BookBody {
  bids?: Lvl[];
  asks?: Lvl[];
}

/** Live touch (bid/ask/mid) for one market · public HTTP. */
export async function fetchPhoenixTouch(symbol: string): Promise<{ bid: number; ask: number; mid: number }> {
  const r = await phxGet<BookBody>(`/v1/view/orderbook/${encodeURIComponent(symbol)}`, 1_000);
  const bid = Number(r?.bids?.[0]?.[0]) || 0;
  const ask = Number(r?.asks?.[0]?.[0]) || 0;
  return { bid, ask, mid: bid && ask ? (bid + ask) / 2 : bid || ask };
}

/** Last hourly funding rate for a market, as a fraction (+ = longs pay). */
export async function fetchPhoenixFunding(symbol: string): Promise<number> {
  const r = await phxGet<{ rates?: { timestamp: number; fundingRatePercentage: string }[] }>(
    `/v1/funding/${encodeURIComponent(symbol)}/rates?limit=4`,
    60_000,
  );
  const rates = [...(r?.rates ?? [])].sort((a, b) => a.timestamp - b.timestamp);
  const last = rates[rates.length - 1];
  return last ? Number(last.fundingRatePercentage) / 100 || 0 : 0;
}

/** One-minute mark closes for the last `n` minutes (oldest first), to seed the wave. */
export async function fetchPhoenixCandles(symbol: string, n = 60): Promise<number[]> {
  const r = await phxGet<{ time: number; close: number; markClose?: number }[]>(
    `/v1/candles/${encodeURIComponent(symbol)}?timeframe=1m&limit=${n}`,
    30_000,
  );
  if (!Array.isArray(r)) return [];
  return [...r]
    .sort((a, b) => a.time - b.time)
    .map((c) => Number(c.markClose ?? c.close))
    .filter((x) => x > 0);
}

/** Every listed ride market with its live touch and funding. */
export async function fetchPhoenixContext(): Promise<{ markets: Record<string, PhoenixMarket> }> {
  const markets: Record<string, PhoenixMarket> = {};
  await Promise.all(
    PHOENIX_ASSETS.map(async (name, i) => {
      const [touch, fundingHourly] = await Promise.all([fetchPhoenixTouch(name), fetchPhoenixFunding(name).catch(() => 0)]);
      if (!touch.mid) return;
      markets[name] = {
        id: i,
        name,
        makerFeeBps: PHOENIX_MAKER_BPS,
        takerFeeBps: PHOENIX_TAKER_BPS,
        bid: touch.bid,
        ask: touch.ask,
        mid: touch.mid,
        fundingHourly,
      };
    }),
  );
  return { markets };
}

/** Native SOL balance (in SOL) for a pubkey · null when the read failed. */
export async function fetchSolBalance(pubkey: string): Promise<number | null> {
  try {
    const r = await fetch(PHOENIX.rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getBalance", params: [pubkey] }),
    }).then((x) => x.json());
    const lamports = r?.result?.value;
    return typeof lamports === "number" ? lamports / 1_000_000_000 : null;
  } catch {
    return null;
  }
}

/** The owner's Phoenix USDC collateral · null when unknown (never "$0" by default). */
export async function fetchPhoenixCollateral(authority: string): Promise<number | null> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const r = await phxGet<any>(`/v1/trader/state/${encodeURIComponent(authority)}`, 3_000);
  if (!r) return null;
  const sub = r?.snapshot?.subaccounts?.[0];
  if (!sub || sub.collateral == null) return 0; // answered, but no Phoenix account yet
  return Number(sub.collateral ?? 0) / 1_000_000; // USDC, 6 decimals
}

export interface PhoenixRoad {
  name: string;
  spreadBps: number;
  /** % move over the last 24 hourly candles */
  move24: number;
  /** funding per hour, in percent (+ = longs pay) */
  fundPct: number;
  /** USD traded over the last 24h */
  vol: number;
}

/** Every ride market's spread, day move, funding and volume (for the pit wall and radio). */
export async function fetchPhoenixRoads(): Promise<PhoenixRoad[]> {
  const rows = await Promise.all(
    PHOENIX_ASSETS.map(async (name) => {
      const [t, f, c] = await Promise.all([
        fetchPhoenixTouch(name),
        fetchPhoenixFunding(name).catch(() => 0),
        phxGet<{ time: number; close: number; volumeQuote?: number }[]>(`/v1/candles/${name}?timeframe=1h&limit=24`, 120_000),
      ]);
      const cs = Array.isArray(c) ? [...c].sort((a, b) => a.time - b.time) : [];
      const first = Number(cs[0]?.close) || 0;
      return {
        name,
        spreadBps: t.bid && t.ask && t.mid ? ((t.ask - t.bid) / t.mid) * 1e4 : 99,
        move24: first && t.mid ? ((t.mid - first) / first) * 100 : 0,
        fundPct: f * 100,
        vol: cs.reduce((s, x) => s + Math.abs(Number(x.volumeQuote) || 0), 0),
      };
    }),
  );
  return rows.filter((r) => r.spreadBps < 99);
}
