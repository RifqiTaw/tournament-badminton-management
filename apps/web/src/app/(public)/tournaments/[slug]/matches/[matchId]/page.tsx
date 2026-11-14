import { notFound } from "next/navigation";

import { LiveMatchDetail } from "@/components/public/live-match-detail";
import { MatchDetailView } from "@/components/public/public-views";
import { RealtimeRefreshBoundary } from "@/components/realtime/realtime-refresh-boundary";
import { ApiClientError } from "@/lib/api/client";
import { publicApi } from "@/lib/api/public";
import { createServerApiClient } from "@/lib/api/server";

export const dynamic = "force-dynamic";

// A tie page refetches five-plus resources, every public page's requests share one
// per-minute budget, and category events arrive with every point: coalesce them.
const TEAM_REFRESH_GAP_MS = 4000;
// A single match's score is kept live in the browser (LiveMatchDetail); the page itself
// only needs re-rendering now and then, for changes beyond the score.
const SINGLE_REFRESH_GAP_MS = 5000;

export default async function MatchPage({
  params,
}: {
  params: Promise<{ slug: string; matchId: string }>;
}) {
  const { slug, matchId } = await params;
  const api = createServerApiClient();
  try {
    const [tournament, match] = await Promise.all([
      publicApi.tournament(api, slug),
      publicApi.match(api, matchId),
    ]);
    const [category, teams] = await Promise.all([
      publicApi.category(api, match.categoryId),
      publicApi.teams(api, match.categoryId),
    ]);
    if (category.tournamentId !== tournament.id) notFound();
    // TEAM NORMAL: a tie shows its rubbers, a rubber shows its tie.
    const [rubbers, tie] = await Promise.all([
      match.kind === "TIE"
        ? publicApi.rubbers(api, match.categoryId, match.id)
        : Promise.resolve([]),
      match.kind === "RUBBER" && match.parentMatchId !== null
        ? publicApi.match(api, match.parentMatchId)
        : Promise.resolve(null),
    ]);
    // A tie's own revision moves only when its result does, while its rubbers change
    // underneath it all match long, and a rubber's page shows its tie's score — so both
    // watch the whole category and refetch on any event. Other matches follow their own
    // revision.
    const teamMatch = match.kind !== "SINGLE" || !!match.relay;
    return (
      <RealtimeRefreshBoundary
        subscription={
          teamMatch
            ? { scope: "CATEGORY", id: match.categoryId }
            : { scope: "MATCH", id: matchId }
        }
        throttleMs={teamMatch ? TEAM_REFRESH_GAP_MS : SINGLE_REFRESH_GAP_MS}
        {...(teamMatch ? {} : { revision: match.revision })}
      >
        {teamMatch ? (
          <MatchDetailView
            match={match}
            category={category}
            tournament={tournament}
            teams={teams.data}
            rubbers={rubbers}
            tie={tie}
          />
        ) : (
          <LiveMatchDetail
            match={match}
            category={category}
            tournament={tournament}
            teams={teams.data}
          />
        )}
      </RealtimeRefreshBoundary>
    );
  } catch (error) {
    if (error instanceof ApiClientError && error.status === 404) notFound();
    throw error;
  }
}
