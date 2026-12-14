"use client";

import { Maximize, Minimize } from "lucide-react";

import { useFullScreen } from "@/lib/full-screen";
import { cn } from "@/lib/utils";

export function FullScreenButton({ className }: { className?: string }) {
  const { active, toggle } = useFullScreen();
  const Icon = active ? Minimize : Maximize;
  return (
    <button
      type="button"
      aria-label={active ? "Keluar dari layar penuh" : "Layar penuh"}
      aria-pressed={active}
      title={active ? "Keluar dari layar penuh" : "Layar penuh"}
      onClick={toggle}
      className={cn("grid size-10 shrink-0 place-items-center rounded-full text-slate-600 active:scale-95 sm:size-11", className)}
    >
      <Icon aria-hidden="true" className="size-5" />
    </button>
  );
}
