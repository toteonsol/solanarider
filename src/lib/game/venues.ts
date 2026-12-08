/**
 * Venue registry, Solana edition: one venue, Phoenix perps on Solana.
 */
export type VenueId = "phoenix";

export interface VenueMeta {
  label: string;
  kind: "perps" | "spot";
  chain: string;
  appUrl: string;
  what: string;
}

export const VENUES: Record<VenueId, VenueMeta> = {
  phoenix: {
    label: "Phoenix",
    kind: "perps",
    chain: "solana",
    appUrl: "https://phoenix.trade",
    what: "fully onchain perp order book on Solana · margined in USDC",
  },
};

/** perp venues a ride can trade on (the nudges' "roads") */
export const VENUE_COUNT = 1;
export const venueMeta = (v: VenueId) => VENUES[v];
