import type { LucideIcon } from "lucide-react";
import Link from "next/link";

import { LinkPending } from "@/components/ui/link-pending";
import { cn } from "@/lib/utils";

export interface SectionTab {
  readonly key: string;
  readonly label: string;
  readonly href: string;
  readonly icon: LucideIcon;
}

/** The tab bar of a public page. Each tab is a link, so every section has its own address. */
export function SectionTabs({
  label,
  tabs,
  active,
}: {
  label: string;
  tabs: readonly SectionTab[];
  active: string;
}) {
  return (
    <nav
      aria-label={label}
      className="mb-6 flex gap-1 rounded-2xl border border-slate-200 bg-white p-1.5 shadow-sm"
    >
      {tabs.map((tab) => (
        <Link
          key={tab.key}
          href={tab.href}
          scroll={false}
          aria-current={active === tab.key ? "page" : undefined}
          // Phones stack icon over label, so every tab fits without sideways scrolling.
          className={cn(
            "relative flex min-h-12 min-w-0 flex-1 flex-col items-center justify-center gap-1 overflow-hidden rounded-xl px-1 py-2 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500 motion-reduce:transition-none sm:flex-row sm:gap-2 sm:px-4 sm:text-sm",
            active === tab.key
              ? "bg-brand-700 text-white shadow-sm"
              : "text-slate-600 hover:bg-brand-50 hover:text-brand-800",
          )}
        >
          <tab.icon aria-hidden="true" className="size-4 shrink-0" />
          {tab.label}
          <LinkPending />
        </Link>
      ))}
    </nav>
  );
}
