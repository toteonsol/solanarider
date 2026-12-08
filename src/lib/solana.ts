/**
 * Solana explorer links (Solscan) for transactions and addresses.
 */
export const txUrl = (sig: string) => `https://solscan.io/tx/${sig}`;
export const addressUrl = (a: string) => `https://solscan.io/account/${a}`;
export const shortHash = (h: string) => (h.length > 12 ? `${h.slice(0, 5)}…${h.slice(-4)}` : h);
