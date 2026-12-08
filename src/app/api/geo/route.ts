/**
 * Region check for live trading. Vercel supplies the visitor's country; the
 * operator can switch live trading off for listed countries with
 * LIVE_GEO_BLOCK (comma separated ISO codes). Phoenix applies its own access
 * rules on top. Practice is open to everyone.
 */
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const country = (req.headers.get("x-vercel-ip-country") || "").toUpperCase() || null;
  const list = (process.env.LIVE_GEO_BLOCK || "")
    .split(",")
    .map((c) => c.trim().toUpperCase())
    .filter(Boolean);
  const blocked = country ? list.includes(country) : false;
  return NextResponse.json({ country, blocked }, { headers: { "Cache-Control": "no-store" } });
}
