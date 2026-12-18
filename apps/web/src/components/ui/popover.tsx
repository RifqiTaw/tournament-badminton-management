"use client";

import { ChevronDown } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * A chip that opens a small panel under it, for settings that should stay out of the way until
 * needed. The panel closes on Escape and on a click outside. It is anchored to the nearest
 * `relative` ancestor from the `sm` breakpoint up, and spans that ancestor on a phone.
 */
export function Popover({
  label,
  trigger,
  tone = "neutral",
  className,
  panelClassName,
  children,
}: {
  /** Accessible name of the panel. */
  label: string;
  /** What the chip shows. */
  trigger: ReactNode;
  tone?: "neutral" | "warning" | "danger";
  className?: string;
  panelClassName?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent | TouchEvent) => {
      if (root.current && !root.current.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("touchstart", close);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("touchstart", close);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  return (
    <div ref={root} className={cn("sm:relative", className)}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-haspopup="dialog"
        onClick={() => setOpen(!open)}
        className={cn(
          "flex h-9 max-w-full items-center gap-2 rounded-full border px-3 text-sm font-medium shadow-sm transition-colors",
          tone === "neutral" && "border-slate-200 bg-white text-slate-900 hover:bg-slate-50",
          tone === "warning" && "border-amber-300 bg-amber-50 text-amber-950 hover:bg-amber-100",
          tone === "danger" && "border-red-300 bg-red-50 text-red-900 hover:bg-red-100",
          open && "ring-2 ring-brand-300",
        )}
      >
        {trigger}
        <ChevronDown aria-hidden="true" className={cn("size-4 shrink-0 transition-transform", open && "rotate-180")} />
      </button>
      {open ? (
        <div
          id={panelId}
          role="dialog"
          aria-label={label}
          className={cn(
            "absolute inset-x-0 top-full z-30 mt-2 rounded-2xl border border-slate-200 bg-white p-4 shadow-xl sm:inset-x-auto sm:left-0 sm:w-[26rem]",
            panelClassName,
          )}
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}
