import { resolveTimeZone, type CategoryDetail } from "@tournament/contracts";
import { notFound, redirect } from "next/navigation";

import { CategoryPicker } from "@/components/public/category-picker";
import {
  CategoryBracketSection,
  CategoryStandingsSection,
} from "@/components/public/category-sections";
import {
  CategoryCards,
  PublicMatches,
  TournamentOverview,
} from "@/components/public/public-views";
import type { TournamentSection } from "@/components/public/tournament-navigation";
import { EmptyState } from "@/components/ui/states";
import type { ApiClient } from "@/lib/api/client";
import { publicApi } from "@/lib/api/public";
import { createServerApiClient } from "@/lib/api/server";

import { loadTournament, orNotFound } from "../load-tournament";

export const dynamic = "force-dynamic";

const SECTIONS: readonly string[] = ["overview", "matches", "standings", "bracket"] satisfies TournamentSection[];
/** Addresses from before the tabs, which all showed the schedule. */
const FORMER_SECTIONS = ["categories", "results"];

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

  return orNotFound(sectionContent(active, slug, categoryId));
}

function sectionContent(active: TournamentSection, slug: string, categoryId: string | string[] | undefined) {
  const api = createServerApiClient();
  switch (active) {
    case "overview":
      return overviewContent(api, slug);
    case "matches":
      return scheduleContent(api, slug);
    case "standings":
    case "bracket":
      return categoryContent(api, slug, active, categoryId);
  }
}

async function overviewContent(api: ApiClient, slug: string) {
  const [tournament, { data: categories }, { data: matches }] = await Promise.all([
    loadTournament(slug),
    publicApi.categories(api, slug),
    publicApi.schedule(api, slug),
  ]);
  return (
    <div className="space-y-8">
      <TournamentOverview tournament={tournament} categories={categories} matches={matches} />
      <section aria-labelledby="kategori-turnamen">
        <h2 id="kategori-turnamen" className="mb-4 text-lg font-bold tracking-tight text-slate-950">
          Kategori
        </h2>
        <CategoryCards slug={slug} categories={categories} />
      </section>
    </div>
  );
}

async function scheduleContent(api: ApiClient, slug: string) {
  const [tournament, { data: categories }, { data: matches }, { data: teams }] = await Promise.all([
    loadTournament(slug),
    publicApi.categories(api, slug),
    publicApi.schedule(api, slug),
    publicApi.tournamentTeams(api, slug),
  ]);
  return (
    <PublicMatches
      matches={matches}
      teams={teams}
      courts={tournament.courts}
      slug={slug}
      timezone={resolveTimeZone(tournament.timezone)}
      categories={categories}
    />
  );
}

/** Standings or bracket: both show one category at a time. */
async function categoryContent(
  api: ApiClient,
  slug: string,
  section: "standings" | "bracket",
  categoryId: string | string[] | undefined,
) {
  const [tournament, { data: categories }] = await Promise.all([
    loadTournament(slug),
    publicApi.categories(api, slug),
  ]);
  const category = categories.find(({ id }) => id === categoryId) ?? defaultCategory(section, categories);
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
        basePath={`/tournaments/${slug}/${section}`}
      />
      {section === "standings" ? (
        <CategoryStandingsSection api={api} category={category} teams={teams} />
      ) : (
        <CategoryBracketSection
          api={api}
          category={category}
          teams={teams}
          courts={tournament.courts}
          slug={slug}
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
