"use client";

import { useEffect } from "react";

/**
 * Installs the court-phone service worker (public/scorer-sw.js), so the scorer screens
 * already used on this phone open again without a connection. Production only: in
 * development, cached build files would hide code changes.
 */
export function ScorerServiceWorker() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/scorer-sw.js", { scope: "/scorer" }).catch(() => {
      // Without it the screens still work online; nothing to tell the scorer.
    });
  }, []);
  return null;
}
