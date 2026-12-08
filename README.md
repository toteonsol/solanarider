# Solana Rider

**Drive the market. Ride it on Solana.**

A racing, surfing and rhythm game where the road is Phoenix's live order book and every lane change can be a real, small, capped perp trade on **Phoenix**, Solana's fully onchain perp exchange. Left lane short, centre flat, right lane long. Practice is free and needs no wallet.

- **Hackathon:** Solana Perps and Prediction Markets Hackathon (Dec 1 to 8, 2026)
- **Live app:** https://solana-rider.vercel.app
- **Licence:** AGPL-3.0

## What's new in this hackathon

Solana Rider is built on a game engine that existed before the hackathon (see "What was already there" below). Everything in this list was built during the hackathon window, on Dec 8, 2026:

1. **Phoenix trade leg.** A new executor (`src/lib/ride/phoenixExecutor.ts`) turns each lane change into one IOC market order on Phoenix through the Rise SDK, with a 0.4% price limit, reduce-only closes, and the fill read back from the trader account on chain.
2. **Phoenix market weather.** All three worlds, the pit wall and the pit radio now read Phoenix: the live order book and fills over Phoenix's public websocket, candles to seed the wave, funding rates, and 24h moves (`src/lib/phoenix/market.ts`, `src/lib/game/liveFeed.ts`, `src/lib/conditions.ts`, `src/lib/useOpportunities.ts`). SOL by default, plus BTC, ETH and HYPE.
3. **Solana wallet and trade key.** Phantom or Solflare connects and owns the rider's Phoenix account. One signature makes a browser trade key the account's position authority and funds it with a little SOL for fees. A new Money tab shows SOL, Phoenix USDC, the key's fee balance and how many orders it pays for, with fund, withdraw-to-wallet, and key backup and restore (`src/lib/wallet/solana.tsx`, `src/components/MoneyScreen.tsx`).
4. **Order inspection without trading.** The cockpit can build the exact transaction a lane change would send (program, accounts, order data) without signing or sending it, so anyone can check the Phoenix integration with no funds at risk.
5. **Solana rebrand and cleanup.** The Monad-only parts (passkey wallet, AUSD margin, Kuru spot tab, the Kuru plus Perpl desk, the Perpl relay) are removed; copy, explorer links (Solscan) and receipts now speak Solana and Phoenix.

**Why Solana:** Phoenix keeps the whole order book on chain, and Solana orders land in about a second for a fraction of a cent, so every lane change in a game can be a real trade on the real market.

## The game

| | |
|---|---|
| **RIDE** | the 3D night drive. Red trucks are the market turning against you; green cars gather where it is pushing. |
| **SURFER** | carve the live price swell. The lip is long, the trough is short; dolphins run with buyers, sharks with sellers. |
| **PULSE** | the rhythm tunnel. The tempo is Phoenix's live order flow. |

All three read Phoenix's live order book and fills for their weather (order-flow imbalance, depth imbalance, signed taker flow) and steer the same engine. In practice it fills on paper at the live mid with Phoenix's taker fee. Once armed, every lane change is one Phoenix order. **Passenger** mode lets an autopilot steer from Phoenix's order flow inside the same rails.

## How it uses Phoenix

```
 Phantom / Solflare (owner)
   │  owns the Phoenix trader account and its USDC
   │  signs ONCE: buildDelegateTrader (+ a small SOL transfer for fees)
   ▼
 Trade key (browser keypair) = position authority
   │  signs every lane change, no popup
   │  buildMarketOrderPacket + buildPlaceMarketOrder  → one IOC order per lane change
   │  can place and close orders, can never withdraw
   ▼
 Phoenix program EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih (Solana mainnet)
   │  position read back: getPhoenixTraderSubaccountAddress + getTraderDecoder
   ▼
 Receipt: every fill with its Solana transaction (Solscan)

 Phoenix websocket wss://perp-api.phoenix.trade/v1/ws  (orderbook + fills channels)
   └─▶ the wave, the road, the beat, the pit wall, the live tape
```

Rise SDK (`@ellipsis-labs/rise` 0.4.66) calls, all in `src/lib/phoenix/rise.ts`:

| Call | Used for |
|---|---|
| `createPhoenixClient({ apiUrl, rpcUrl })` | the client, with exchange metadata loaded before any order |
| `client.ixs.buildDelegateTrader({ traderWallet, newPositionAuthority, ... })` | the one-time approval the owner wallet signs |
| `client.orderPackets.buildMarketOrderPacket({ symbol, side, baseUnits, priceLimitUsd, orderFlags })` | the IOC packet for a lane change, with a price limit, reduce-only for closes |
| `client.ixs.buildPlaceMarketOrder({ authority, positionAuthority, symbol, orderPacket, ... })` | the order instruction, signed by the trade key |
| `getPhoenixTraderSubaccountAddress` + `getTraderDecoder` | the real on-chain position after every order |

Public reads (no key): `/v1/view/orderbook/{SYM}`, `/v1/candles/{SYM}`, `/v1/funding/{SYM}/rates`, `/v1/trader/state/{owner}` on `https://perp-api.phoenix.trade`.

A landed transaction is not treated as a fill. The executor reads the position before and after each order and books only what moved. A transaction whose confirmation is lost is followed by its signature, never re-signed blind, so one lane change can never become two orders.

## Safety rails (every live ride)

- **Clip cap:** each position is the same small notional, hard-capped at $100 (default $10).
- **Price limit:** every order is an IOC with a limit 0.4% from mid.
- **Stop:** a position that moves past the stop against you closes.
- **Max loss:** the ride ends itself once net P&L reaches your limit (default $3, max $25).
- **Timer and throttle:** rides end on time, with a minimum gap between orders.
- **Flatten on every exit:** end, stop, max loss, unmount or leaving the screen all close the position. Closes are reduce-only and sized to the on-chain position.
- **Starts flat:** a live ride refuses to start if you already hold that market on Phoenix.
- **Trade key limits:** the key can place and close orders and spend its own fee SOL. It can never withdraw USDC; only the owner wallet can. The owner can replace it by approving another key.

Phoenix accounts are cross-margined, so margin comes from the whole account; the clip cap is what keeps each position small. This is a game on a real market: trades can lose money and every order pays Phoenix's fee. Nothing here is advice or a promise of returns.

## Try it

**Practice (no wallet):** open the app, tap "take a free lap", pick a world. The road is Phoenix's live SOL book.

**Live:**
1. Have a Phoenix account with a few USDC (deposit on phoenix.trade with Phantom or Solflare).
2. In Solana Rider, open Money, connect the same wallet, tap "Approve the trade key" (one signature; it also sends 0.008 SOL for fees).
3. Open Trade, check the four lights, tap "go live", pick a world.
4. Money > "Withdraw to wallet" sends the trade key's leftover SOL back any time.

## Run it

```bash
pnpm install
cp .env.example .env.local   # optional: set NEXT_PUBLIC_SOLANA_RPC_URL to your own RPC for live play
pnpm dev                     # http://localhost:3000
pnpm build                   # production build
pnpm verify:engine           # safety-rail checks for the ride engine
```

No server, database or relay is needed: Phoenix's API and websocket are public with CORS open.

## What was already there (pre-existing work, disclosed)

- **The game engine, the three worlds and the UI** come from the author's earlier **Monad Rider** (github.com/toteonsol/monadrider, AGPL-3.0, built Oct 2026 for Monad's Metropolis hackathon), which grew out of the author's private **Ride the Now / Hyperider** app. That includes the ride engine and rails (`src/lib/ride/engine.ts`), Passenger, the worlds (`ThreeRide`, `SurfRide`, `PulseRide`), the Paddock, the pit wall and radio, receipts and the Logbook.
- **The Phoenix order core** (`src/lib/phoenix/rise.ts`, `agent.ts`, `phantom.ts`, and parts of `config.ts`) is adapted from the author's Hyperider app, which already trades Phoenix on Solana mainnet. For this hackathon it gained the price limit, reduce-only closes and the no-send order preview, and lost the maker and builder-fee paths.
- Third-party: `@ellipsis-labs/rise` (MIT), `@solana/web3.js` (Apache-2.0), Next.js, React, three.js, framer-motion.
- AI coding tools (Claude Code) were used to build this edition.

## Not tested yet

- No live mainnet order was placed from this edition during the build. Order building was verified by constructing (not sending) the transaction against Phoenix's mainnet program in the app; the same order code runs in production in Hyperider.

## Licence

AGPL-3.0. See `LICENSE`.
