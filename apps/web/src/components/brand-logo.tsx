import { Trophy } from "lucide-react";
import Link from "next/link";

import { cn } from "@/lib/utils";

/** The app mark and wordmark, shared by every shell so the brand reads the same everywhere. */
export function BrandLogo({
  href = "/tournaments",
  inverted = false,
  className,
  textClassName,
}: {
  href?: string;
  inverted?: boolean;
  className?: string;
  /** Lets a compact layout hide the wordmark and keep only the mark. */
  textClassName?: string;
}) {
  return (
    <Link
      href={href}
      className={cn(
        "flex items-center gap-2.5 font-bold tracking-tight",
        inverted ? "text-white" : "text-slate-950",
        className,
      )}
    >
      <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-brand-500 to-brand-800 text-white shadow-md shadow-brand-900/20">
        <Trophy className="size-5" />
      </span>
      <span className={cn("leading-tight", textClassName)}>
        CourtControl
        <span
          className={cn(
            "block text-xs font-medium",
            inverted ? "text-brand-300" : "text-brand-700",
          )}
        >
          Turnamen bulu tangkis
        </span>
      </span>
    </Link>
  );
}
