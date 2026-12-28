import { cn } from "@/lib/utils";

/** A grey block standing in for content that is still loading. */
export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("rounded-xl bg-slate-200/80 motion-safe:animate-pulse", className)} />;
}
