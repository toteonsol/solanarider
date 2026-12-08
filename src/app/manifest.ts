import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Solana Rider",
    short_name: "Solana Rider",
    description: "Drive the market, ride it on Solana. Every lane change is a real, capped Phoenix perp trade.",
    start_url: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#0e091c",
    theme_color: "#0e091c",
    icons: [
      { src: "/icons/192", sizes: "192x192", type: "image/png" },
      { src: "/icons/512", sizes: "512x512", type: "image/png" },
      { src: "/icons/512", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
