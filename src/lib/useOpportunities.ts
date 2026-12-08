"use client";
/**
 * Reads Phoenix's public market data and posts timely, plain-words cards to the
 * pit radio: the day's biggest mover, funding that pays one side, and the
 * busiest book. At most one card per kind per market per hour.
 */
import { useEffect } from "react";
import { radio } from "./radio";
import { fetchPhoenixRoads, type PhoenixRoad } from "./phoenix/config";

const pct = (x: number, dp = 2) => `${x >= 0 ? "+" : "−"}${Math.abs(x).toFixed(dp)}%`;

export function scan(roads: PhoenixRoad[]) {
  const hour = Math.floor(Date.now() / 3_600_000);
  const rows = roads.map((r) => ({ name: r.name, move: r.move24, fund: r.fundPct, every: 60, vol: r.vol }));

  const mover = [...rows].sort((a, b) => Math.abs(b.move) - Math.abs(a.move))[0];
  if (mover && Math.abs(mover.move) >= 2) {
    const up = mover.move > 0;
    radio(
      {
        kind: "opportunity",
        tone: "info",
        title: `${mover.name} ${pct(mover.move)} today on Phoenix`,
        body: up
          ? `Buyers have had the day. Ride the crest with them, or wait in the line for the turn. Your clip and stop stay the same.`
          : `Sellers have had the day. The trough is where shorts ride it; a long here is a bet on the bounce. Your clip and stop stay the same.`,
        asset: mover.name,
      },
      `mover-${mover.name}-${hour}`,
    );
  }

  const fund = [...rows].sort((a, b) => Math.abs(b.fund) - Math.abs(a.fund))[0];
  if (fund && Math.abs(fund.fund) >= 0.003) {
    const longsPay = fund.fund > 0;
    radio(
      {
        kind: "opportunity",
        tone: "good",
        title: `Funding on ${fund.name}: ${longsPay ? "longs pay shorts" : "shorts pay longs"}`,
        body: `${pct(fund.fund, 4)} every ${fund.every} min. Holding the ${longsPay ? "trough (short)" : "crest (long)"} collects it while the position is open; the other side pays it.`,
        asset: fund.name,
      },
      `fund-${fund.name}-${hour}`,
    );
  }

  const busy = [...rows].sort((a, b) => b.vol - a.vol)[0];
  if (busy && busy.vol > 0) {
    radio(
      {
        kind: "opportunity",
        tone: "info",
        title: `${busy.name} is the busiest Phoenix book today`,
        body: "The most volume means the most liquidity to fill against: your lane changes land closest to the price you see.",
        asset: busy.name,
      },
      `busy-${busy.name}-${Math.floor(hour / 4)}`,
    );
  }
}

export function useOpportunities() {
  useEffect(() => {
    let dead = false;
    const read = async () => {
      try {
        const rows = await fetchPhoenixRoads();
        if (!dead && rows.length) scan(rows);
      } catch {}
    };
    const first = setTimeout(read, 4000); // let the page settle first
    const t = setInterval(read, 30_000);
    return () => {
      dead = true;
      clearTimeout(first);
      clearInterval(t);
    };
  }, []);
}
