import type { ReactNode } from "react";

import { TournamentHero } from "@/components/public/public-views";
import { TournamentNavigation } from "@/components/public/tournament-navigation";
import { RealtimeRefreshBoundary } from "@/components/realtime/realtime-refresh-boundary";

import { loadTournament } from "./load-tournament";

/**
 * Score cards patch themselves from the browser on every rally (see PublicMatchFilters),
 * so a full server re-render is only needed for slower changes — results, standings, new
 * fixtures — and is kept to one every few seconds to spare the API rate limit.
 */
const REFRESH_GAP_MS = 5000;

/** What the tabs share. It stays in place while switching, so only the section is loaded. */
export default async function TournamentLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const tournament = await loadTournament(slug);
  return (
    <RealtimeRefreshBoundary subscription={{ scope: "TOURNAMENT", id: tournament.id }} throttleMs={REFRESH_GAP_MS}>
      <TournamentHero tournament={tournament} />
      <TournamentNavigation slug={slug} />
      {children}
    </RealtimeRefreshBoundary>
  );
}
