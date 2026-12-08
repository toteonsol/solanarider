import { ImageResponse } from "next/og";

/** The project logo, 1000×1000: the wave mark over the wordmark, Solana edition. */
export async function GET() {
  return new ImageResponse(
    (
      <div
        style={{
          width: 1000,
          height: 1000,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          background: "radial-gradient(70% 60% at 50% 35%, #36146b 0%, #0e091c 70%)",
        }}
      >
        <svg width="560" height="360" viewBox="0 0 560 360">
          <path d="M20 260 C 120 260, 150 90, 280 90 S 440 260, 540 180 L 540 360 L 20 360 Z" fill="#9945ff" />
          <path d="M20 260 C 120 260, 150 90, 280 90 S 440 260, 540 180" stroke="#14f195" strokeWidth="22" fill="none" strokeLinecap="round" />
          <circle cx="300" cy="64" r="30" fill="#f3f0ff" />
          <ellipse cx="300" cy="104" rx="70" ry="14" fill="#14f195" />
        </svg>
        <div style={{ display: "flex", marginTop: 46, fontSize: 112, fontWeight: 900, letterSpacing: -4, color: "#f3f0ff" }}>
          SOLANA<span style={{ color: "#ab6cff", marginLeft: 22 }}>RIDER</span>
        </div>
        <div style={{ display: "flex", marginTop: 14, fontSize: 34, letterSpacing: 8, color: "#a49dc9" }}>DRIVE THE MARKET</div>
      </div>
    ),
    { width: 1000, height: 1000 },
  );
}
