import type { Metadata } from "next";
import { addressUrl } from "@/lib/solana";
import { Roadmap } from "@/components/Roadmap";

export const metadata: Metadata = {
  title: "How it works · Solana Rider",
  description: "A racing, surfing and rhythm game where the live Phoenix order book is the road and every lane change is a real, capped Phoenix perp trade on Solana.",
};

const PHOENIX_PROGRAM = "EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih";

const FLOW = [
  { k: "Wallet", v: "Connect Phantom or Solflare. It owns your Phoenix account and your USDC." },
  { k: "Approve", v: "One signature makes a small trade key in this browser the position authority of your Phoenix account, and sends it a little SOL for fees." },
  { k: "Margin", v: "Your USDC stays in your own Phoenix account. Deposit and withdraw it on phoenix.trade." },
  { k: "Lane change", v: "Steer left (short), centre (flat) or right (long). The trade key signs one IOC market order on Phoenix." },
  { k: "Receipt", v: "Each fill links to its Solana transaction, and the position is read back from Phoenix on chain." },
];

const WHY_SOLANA = [
  ["A fully onchain order book", "Phoenix matches on Solana itself, so the book and the tape the game rides are the real market, readable by anyone."],
  ["Fast and cheap orders", "About a second to land and a fraction of a cent in fees per order, so every lane change can be a real trade."],
  ["Delegated trading", "Phoenix lets an owner name a separate position authority. The game key trades; only the owner can withdraw."],
  ["Wallets people already have", "Phantom and Solflare connect in one tap. No new chain, no bridge."],
];

export default function About() {
  return (
    <main className="mx-auto max-w-3xl px-4 pb-16 pt-[calc(24px+var(--safe-top))]">
      <a href="/" className="label hover:text-lavender">
        ← Back to the paddock
      </a>
      <h1 className="font-display mt-4 text-4xl font-bold leading-tight sm:text-5xl">
        Drive the market.
        <br />
        <span className="text-solana">Ride it on Solana.</span>
      </h1>
      <p className="mt-4 max-w-2xl text-lg leading-relaxed text-lavender/90">
        Solana Rider turns trading into a game you already understand. Phoenix&apos;s live order book draws the road, the wave and
        the beat. Hold the right lane and you&apos;re long, the left lane and you&apos;re short, the centre and you&apos;re flat. In
        practice it is free. Live, every lane change is a real, small, capped Phoenix perp trade on your own account.
      </p>

      <Section title="One lane change, end to end">
        <ol className="grid gap-2 sm:grid-cols-5">
          {FLOW.map((f, i) => (
            <li key={f.k} className="card px-4 py-3">
              <div className="num text-xs text-solana">0{i + 1}</div>
              <div className="font-display mt-1 font-bold">{f.k}</div>
              <p className="mt-1 text-sm text-lavender/80">{f.v}</p>
            </li>
          ))}
        </ol>
      </Section>

      <Section title="Why Solana and Phoenix">
        <div className="grid gap-2 sm:grid-cols-2">
          {WHY_SOLANA.map(([k, v]) => (
            <div key={k} className="card px-4 py-3">
              <div className="font-display font-bold text-cyan">{k}</div>
              <p className="mt-1 text-sm text-lavender/80">{v}</p>
            </div>
          ))}
        </div>
      </Section>

      <Section title="Three worlds, one engine">
        <div className="grid gap-2 sm:grid-cols-3">
          <Card k="Ride" v="The 3D night drive. Red trucks are the market turning against you; green cars gather where it is pushing." />
          <Card k="Surfer" v="Carve the live price swell. The lip is long, the trough is short; whale prints surface as gems." />
          <Card k="Pulse" v="The rhythm tunnel. Its tempo is Phoenix's live order flow." />
        </div>
        <p className="mt-2 text-sm text-lavender/80">
          Passenger mode lets an autopilot steer from Phoenix&apos;s live order flow inside the same rails, and hands back a P&amp;L and risk receipt.
        </p>
      </Section>

      <Section title="Safety rails on every ride">
        <ul className="card space-y-1.5 px-5 py-4 text-sm text-lavender/90">
          <li>· Clip cap: every position is the same small size, hard-capped at $100.</li>
          <li>· Price limit: every order is an IOC with a limit 0.4% from mid, so a thin book can&apos;t give a wild fill.</li>
          <li>· Stop: a position that moves past your stop against you closes.</li>
          <li>· Max loss: the ride ends itself when net P&amp;L hits your limit.</li>
          <li>· Timer and throttle: rides end on time, and a twitchy thumb can&apos;t churn fees.</li>
          <li>· Flatten on every exit: end, stop, max loss, or leaving the screen. Closes are reduce-only.</li>
          <li>· Starts flat: a live ride refuses to start if you already hold that market on Phoenix.</li>
          <li>· The trade key can never withdraw. Your wallet keeps that power.</li>
        </ul>
        <p className="mt-2 text-sm text-lavender/70">
          This is a game on a real market. Trades can lose money, fees apply on every order, and nothing here is advice or a promise of returns.
        </p>
      </Section>

      <Roadmap />

      <Section title="Follow and contact">
        <div className="card flex flex-wrap gap-2 px-5 py-4 text-sm">
          <a href="https://x.com/web3wikis" target="_blank" rel="noreferrer" className="btn btn-ghost">
            X · @web3wikis
          </a>
          <a href="https://t.me/surpassinggoogle" target="_blank" rel="noreferrer" className="btn btn-ghost">
            Telegram · @surpassinggoogle
          </a>
        </div>
      </Section>

      <Section title="On Solana mainnet">
        <div className="card divide-y divide-line px-5 text-sm">
          <Row k="Phoenix perps program" a={PHOENIX_PROGRAM} />
        </div>
      </Section>
    </main>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mt-10">
      <h2 className="label mb-3">{title}</h2>
      {children}
    </section>
  );
}

function Card({ k, v }: { k: string; v: string }) {
  return (
    <div className="card px-4 py-3">
      <div className="font-display font-bold">{k}</div>
      <p className="mt-1 text-sm text-lavender/80">{v}</p>
    </div>
  );
}

function Row({ k, a }: { k: string; a: string }) {
  return (
    <div className="flex items-center justify-between gap-3 py-2.5">
      <span>{k}</span>
      <a href={addressUrl(a)} target="_blank" rel="noreferrer" className="num truncate text-cyan">
        {a.slice(0, 10)}…{a.slice(-6)} ↗
      </a>
    </div>
  );
}
