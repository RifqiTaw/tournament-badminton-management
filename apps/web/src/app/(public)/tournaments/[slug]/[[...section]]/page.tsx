import { resolveTimeZone } from "@tournament/contracts";
import { notFound } from "next/navigation";

import {
  PublicMatches,
  TournamentHero,
} from "@/components/public/public-views";
import { RealtimeRefreshBoundary } from "@/components/realtime/realtime-refresh-boundary";
import { ApiClientError } from "@/lib/api/client";
import { publicApi } from "@/lib/api/public";
import { createServerApiClient } from "@/lib/api/server";

export const dynamic = "force-dynamic";

/**
 * Score cards patch themselves from the browser on every rally (see PublicMatchFilters),
 * so a full server re-render is only needed for slower changes — results, standings, new
 * fixtures — and is kept to one every few seconds to spare the API rate limit.
 */
const SCHEDULE_REFRESH_GAP_MS = 5000;

export default async function TournamentPage({
  params,
}: {
  params: Promise<{ slug: string; section?: string[] }>;
}) {
  const { slug, section } = await params;
  const active = section?.[0] ?? "matches";
  if (
    !["overview", "categories", "matches", "results"].includes(active) ||
    (section?.length ?? 0) > 1
  )
    notFound();
  const api = createServerApiClient();
  try {
    const [tournament, categoriesResponse] = await Promise.all([
      publicApi.tournament(api, slug),
      publicApi.categories(api, slug),
    ]);
    const categories = categoriesResponse.data;
    const [schedule, teamResponses] = await Promise.all([
      publicApi.schedule(api, slug),
      Promise.all(
        categories.map((category) => publicApi.teams(api, category.id)),
      ),
    ]);
    return (
      <RealtimeRefreshBoundary
        subscription={{ scope: "TOURNAMENT", id: tournament.id }}
        throttleMs={SCHEDULE_REFRESH_GAP_MS}
      >
        <TournamentHero tournament={tournament} categories={categories} />
        <PublicMatches
          matches={schedule.data}
          teams={teamResponses.flatMap((response) => response.data)}
          courts={tournament.courts}
          slug={slug}
          timezone={resolveTimeZone(tournament.timezone)}
          categories={categories}
        />
      </RealtimeRefreshBoundary>
    );
  } catch (error) {
    if (error instanceof ApiClientError && error.status === 404) notFound();
    throw error;
  }
}
