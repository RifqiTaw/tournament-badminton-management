"use client";

import { Loader2 } from "lucide-react";
import { useLinkStatus } from "next/link";

/**
 * Put inside a `<Link className="relative ...">`. While the page is opening it covers the link
 * with a spinner and swallows further clicks, so a slow connection cannot be spammed into
 * several navigations. The link needs `relative` (and usually `overflow-hidden`).
 */
export function LinkPending({ label = "Membuka…" }: { label?: string }) {
  const { pending } = useLinkStatus();
  if (!pending) return null;
  return (
    <span
      role="status"
      aria-label={label}
      // Fades in after a moment: a page that opens at once should not flash a spinner.
      className="absolute inset-0 z-10 grid cursor-wait place-items-center bg-white/70 backdrop-blur-[1px] animate-[fade-in_0.15s_ease-out_0.15s_backwards]"
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <Loader2 aria-hidden="true" className="size-7 text-brand-700 motion-safe:animate-spin" />
    </span>
  );
}
