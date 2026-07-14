"use client";

import { useEffect } from "react";

/**
 * Suppresses the Phantom wallet browser-extension console error
 * ("Unable to set window.solana") from appearing in Next.js's dev overlay.
 * Phantom itself still works fine — this only hides the noisy log.
 */
export function SuppressPhantomError() {
  useEffect(() => {
    const original = console.error.bind(console);
    console.error = (...args: unknown[]) => {
      const msg = typeof args[0] === "string" ? args[0] : "";
      if (msg.includes("window.solana") || msg.includes("Phantom")) return;
      original(...args);
    };
    return () => {
      console.error = original;
    };
  }, []);

  return null;
}
