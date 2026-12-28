import {
  resolveTimeZone,
  type CategoryDetail,
  type TournamentDetail,
} from "@tournament/contracts";
import { notFound, redirect } from "next/navigation";
import type { ReactNode } from "react";

import { CategoryPicker } from "@/components/public/category-picker";
import {
  CategoryBracketSection,
  CategoryStandingsSection,
} from "@/components/public/category-sections";
import {
  CategoryCards,
  PublicMatches,
  TournamentHero,
  TournamentNavigation,
  TournamentOverview,
  type TournamentSection,
} from "@/components/public/public-views";
import { RealtimeRefreshBoundary } from "@/components/realtime/realtime-refresh-boundary";
import { EmptyState } from "@/components/ui/states";
import { ApiClientError, type ApiClient } from "@/lib/api/client";
import { publicApi } from "@/lib/api/public";
import { createServerApiClient } from "@/lib/api/server";

export const dynamic = "force-dynamic";

/**
 * Score cards patch themselves from the browser on every rally (see PublicMatchFilters),
 * so a full server re-render is only needed for slower changes — results, standings, new
 * fixtures — and is kept to one every few seconds to spare the API rate limit.
 */
const SCHEDULE_REFRESH_GAP_MS = 5000;

const SECTIONS: readonly string[] = ["overview", "matches", "standings", "bracket"] satisfies TournamentSection[];
/** Addresses from before the tabs, which all showed the schedule. */
const FORMER_SECTIONS = ["categories", "results"];

interface SectionProps {
  api: ApiClient;
  tournament: TournamentDetail;
  categories: CategoryDetail[];
}

export default async function TournamentPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string; section?: string[] }>;
  searchParams: Promise<{ category?: string | string[] }>;
}) {
  const [{ slug, section = [] }, { category: categoryId }] = await Promise.all([params, searchParams]);
  const requested = section[0] ?? "matches";
  if (section.length > 1) notFound();
  if (FORMER_SECTIONS.includes(requested)) redirect(`/tournaments/${slug}`);
  if (!SECTIONS.includes(requested)) notFound();
  const active = requested as TournamentSection;

  const api = createServerApiClient();
  try {
    const [tournament, { data: categories }] = await Promise.all([
      publicApi.tournament(api, slug),
      publicApi.categories(api, slug),
    ]);
    const chosen = categories.find((category) => category.id === categoryId);
    return (
      <RealtimeRefreshBoundary
        subscription={{ scope: "TOURNAMENT", id: tournament.id }}
        throttleMs={SCHEDULE_REFRESH_GAP_MS}
      >
        <TournamentHero tournament={tournament} />
        <TournamentNavigation slug={slug} active={active} categoryId={chosen?.id} />
        {await sectionContent(active, { api, tournament, categories }, chosen)}
      </RealtimeRefreshBoundary>
    );
  } catch (error) {
    if (error instanceof ApiClientError && error.status === 404) notFound();
    throw error;
  }
}

function sectionContent(
  active: TournamentSection,
  props: SectionProps,
  chosen: CategoryDetail | undefined,
): Promise<ReactNode> {
  switch (active) {
    case "overview":
      return overviewContent(props);
    case "matches":
      return scheduleContent(props);
    case "standings":
    case "bracket":
      return categoryContent(active, props, chosen);
  }
}

async function overviewContent({ api, tournament, categories }: SectionProps) {
  const schedule = await publicApi.schedule(api, tournament.slug);
  return (
    <div className="space-y-8">
      <TournamentOverview tournament={tournament} categories={categories} matches={schedule.data} />
      <section aria-labelledby="kategori-turnamen">
        <h2 id="kategori-turnamen" className="mb-4 text-lg font-bold tracking-tight text-slate-950">
          Kategori
        </h2>
        <CategoryCards slug={tournament.slug} categories={categories} />
      </section>
    </div>
  );
}

async function scheduleContent({ api, tournament, categories }: SectionProps) {
  const [schedule, teams] = await Promise.all([
    publicApi.schedule(api, tournament.slug),
    Promise.all(categories.map((category) => publicApi.teams(api, category.id))),
  ]);
  return (
    <PublicMatches
      matches={schedule.data}
      teams={teams.flatMap((response) => response.data)}
      courts={tournament.courts}
      slug={tournament.slug}
      timezone={resolveTimeZone(tournament.timezone)}
      categories={categories}
    />
  );
}

/** Standings or bracket: both show one category at a time. */
async function categoryContent(
  section: "standings" | "bracket",
  { api, tournament, categories }: SectionProps,
  chosen: CategoryDetail | undefined,
) {
  const category = chosen ?? defaultCategory(section, categories);
  if (!category)
    return (
      <EmptyState title="Belum ada kategori" description="Kategori pertandingan belum dipublikasikan." />
    );
  const { data: teams } = await publicApi.teams(api, category.id);
  return (
    <>
      <CategoryPicker
        categories={categories}
        selectedId={category.id}
        basePath={`/tournaments/${tournament.slug}/${section}`}
      />
      {section === "standings" ? (
        <CategoryStandingsSection api={api} category={category} teams={teams} />
      ) : (
        <CategoryBracketSection
          api={api}
          category={category}
          teams={teams}
          courts={tournament.courts}
          slug={tournament.slug}
          timezone={resolveTimeZone(tournament.timezone)}
        />
      )}
    </>
  );
}

/** The first category with something to show in the section, else the first one. */
function defaultCategory(section: "standings" | "bracket", categories: CategoryDetail[]) {
  const started =
    section === "standings"
      ? categories.find(({ formatSummary, status }) => formatSummary.groupStage !== null && status !== "DRAFT" && status !== "REGISTRATION")
      : categories.find(({ formatSummary, status }) => formatSummary.knockout !== null && (status === "KNOCKOUT_STAGE" || status === "COMPLETED"));
  return started ?? categories[0];
}
