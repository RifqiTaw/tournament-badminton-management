"use client";

import { CalendarDays, ClipboardList, Medal, Trophy } from "lucide-react";
import { usePathname, useSearchParams } from "next/navigation";

import { SectionTabs } from "@/components/public/section-tabs";

export type TournamentSection = "overview" | "matches" | "standings" | "bracket";

/**
 * The tournament's tabs. They live in the layout, which stays while the sections under it
 * change, so the open section is read from the address.
 */
export function TournamentNavigation({ slug }: { slug: string }) {
  const root = `/tournaments/${slug}`;
  const pathname = usePathname() ?? root;
  // Kept when switching between standings and bracket.
  const categoryId = useSearchParams()?.get("category");
  const query = categoryId ? `?category=${encodeURIComponent(categoryId)}` : "";
  return (
    <SectionTabs
      label="Bagian turnamen"
      active={pathname.split("/")[3] || "matches"}
      tabs={[
        { key: "overview", label: "Ringkasan", href: `${root}/overview`, icon: ClipboardList },
        { key: "matches", label: "Jadwal", href: root, icon: CalendarDays },
        { key: "standings", label: "Klasemen", href: `${root}/standings${query}`, icon: Medal },
        { key: "bracket", label: "Bagan", href: `${root}/bracket${query}`, icon: Trophy },
      ]}
    />
  );
}
