"use client";
import { useEffect } from "react";
import { SolanaProvider } from "@/lib/wallet/solana";

export function Providers({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    if ("serviceWorker" in navigator && process.env.NODE_ENV === "production") {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }
  }, []);
  return <SolanaProvider>{children}</SolanaProvider>;
}
