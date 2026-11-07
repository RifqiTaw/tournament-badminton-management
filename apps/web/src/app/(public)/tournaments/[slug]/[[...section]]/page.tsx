import { notFound } from "next/navigation";

import {
  CategoryCards,
  PublicMatches,
  TournamentHero,
  TournamentNavigation,
  TournamentOverview,
} from "@/components/public/public-views";
import { RealtimeRefreshBoundary } from "@/components/realtime/realtime-refresh-boundary";
import { ApiClientError } from "@/lib/api/client";
import { publicApi } from "@/lib/api/public";
import { createServerApiClient } from "@/lib/api/server";

export const dynamic = "force-dynamic";

export default async function TournamentPage({
  params,
}: {
  params: Promise<{ slug: string; section?: string[] }>;
}) {
  const { slug, section } = await params;
  const active = section?.[0] ?? "overview";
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
    let content = (
      <TournamentOverview tournament={tournament} categories={categories} />
    );
    if (active === "categories")
      content = <CategoryCards slug={slug} categories={categories} />;
    if (active === "matches" || active === "results") {
      const [schedule, teamResponses] = await Promise.all([
        publicApi.schedule(api, slug),
        Promise.all(
          categories.map((category) => publicApi.teams(api, category.id)),
        ),
      ]);
      content = (
        <PublicMatches
          matches={schedule.data}
          teams={teamResponses.flatMap((response) => response.data)}
          courts={tournament.courts}
          slug={slug}
          mode={active === "results" ? "completed" : "upcoming"}
          timezone={tournament.timezone}
          categories={categories}
        />
      );
    }
    return (
      <RealtimeRefreshBoundary
        subscription={{ scope: "TOURNAMENT", id: tournament.id }}
      >
        <TournamentHero tournament={tournament} />
        <TournamentNavigation slug={slug} active={active} />
        {content}
      </RealtimeRefreshBoundary>
    );
  } catch (error) {
    if (error instanceof ApiClientError && error.status === 404) notFound();
    throw error;
  }
}
