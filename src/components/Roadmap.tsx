/**
 * What's coming · the road ahead, on the home screen and /about. Honest status
 * chips: live (shipped), next (building now), soon, later.
 */
const ITEMS: { s: "live" | "next" | "soon" | "later"; t: string; d: string }[] = [
  { s: "live", t: "Phoenix trade leg", d: "every lane change is one IOC market order on Phoenix, from a trade-only key on your own account." },
  { s: "live", t: "Phoenix weather", d: "all three worlds read Phoenix's live order book and fills on Solana." },
  { s: "live", t: "Pit wall + pit radio", d: "market weather, sit-out, better roads with the numbers, opportunity cards, coaching from your own rides." },
  { s: "next", t: "Prediction lanes", d: "call the next minute (up, flat, down) on the same road, scored against Phoenix's own mark price." },
  { s: "next", t: "Share cards + ride replays", d: "clip a drive with its real Solana transactions on it, made for X, TikTok and streams." },
  { s: "soon", t: "Isolated-margin rides", d: "a ride that can only ever lose what you put in its own Phoenix subaccount." },
  { s: "soon", t: "Multi-market rides", d: "one drive, several Phoenix markets: steer a basket instead of a single road." },
  { s: "soon", t: "Leagues + convoys", d: "ride with friends, weekly leagues, streak buys tied to the daily set." },
  { s: "later", t: "Ride widget for wallets", d: "any wallet or game can host a ride lane: Solana trading as an in-app experience." },
];

const CHIP = {
  live: "border-chart text-chart",
  next: "border-papaya text-papaya",
  soon: "border-sky text-sky",
  later: "border-steel text-flat",
} as const;

export function Roadmap() {
  return (
    <div className="mt-9 w-full">
      <div className="display text-[19px] font-black uppercase text-bone min-[900px]:text-[22px]">What&apos;s coming</div>
      <p className="mt-1 text-[12.5px] text-flat">what's shipped and what's next</p>
      <div className="mt-3 grid grid-cols-1 border-2 border-steel min-[640px]:grid-cols-2 min-[980px]:grid-cols-3">
        {ITEMS.map((x) => (
          <div key={x.t} className="border-b border-dashed border-hairline bg-ink-soft/60 px-4 py-3.5 min-[640px]:border-r">
            <div className="flex items-center gap-2">
              <span className={`display border px-1.5 py-0.5 text-[9px] font-black uppercase tracking-wide ${CHIP[x.s]}`}>{x.s}</span>
              <span className="display text-[13.5px] font-bold text-bone">{x.t}</span>
            </div>
            <p className="mt-1 text-[11.5px] leading-snug text-flat">{x.d}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
