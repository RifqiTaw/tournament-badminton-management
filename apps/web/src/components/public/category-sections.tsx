import type { CategoryDetail, Court, Team } from "@tournament/contracts";

import { BracketView } from "@/components/public/bracket-view";
import { StandingsView } from "@/components/public/public-views";
import { EmptyState } from "@/components/ui/states";
import { ApiClientError, type ApiClient } from "@/lib/api/client";
import { publicApi } from "@/lib/api/public";

/**
 * A category's standings and bracket, each loading its own data. Shared by the tournament
 * page and the category page.
 */

/** Groups, standings and bracket of an imported (PBSI) schedule are published by the organiser. */
export function ImportedScheduleNote() {
  return (
    <p className="rounded-2xl border border-slate-200 bg-white p-5 text-sm leading-relaxed text-slate-600">
      Grup, klasemen, dan bagan kategori ini diumumkan panitia dari sistem PBSI (Tournament Planner). Di sini Anda
      bisa mengikuti jadwal dan skor langsung setiap pertandingan.
    </p>
  );
}

export async function CategoryStandingsSection({
  api,
  category,
  teams,
}: {
  api: ApiClient;
  category: CategoryDetail;
  teams: Team[];
}) {
  if (category.scheduleSource === "IMPORT") return <ImportedScheduleNote />;
  if (category.formatSummary.groupStage === null)
    return (
      <EmptyState
        title="Kategori ini tanpa fase grup"
        description="Pertandingan langsung memakai sistem gugur. Lihat perjalanannya di tab Bagan."
      />
    );
  return (
    <StandingsView
      standings={await publicApi.standings(api, category.id)}
      teams={teams}
      relay={category.teamMatchFormat === "RELAY"}
    />
  );
}

export async function CategoryBracketSection({
  api,
  category,
  teams,
  courts,
  slug,
  timezone,
}: {
  api: ApiClient;
  category: CategoryDetail;
  teams: Team[];
  courts: Court[];
  slug: string;
  timezone: string;
}) {
  if (category.scheduleSource === "IMPORT") return <ImportedScheduleNote />;
  if (category.formatSummary.knockout === null)
    return (
      <EmptyState
        title="Kategori ini tanpa babak gugur"
        description="Juara ditentukan dari peringkat grup. Lihat di tab Klasemen."
      />
    );
  const view = await publicApi.bracket(api, category.id).catch((error: unknown) => {
    // Not drawn yet.
    if (error instanceof ApiClientError && error.status === 404) return null;
    throw error;
  });
  return <BracketView view={view} teams={teams} courts={courts} slug={slug} timezone={timezone} />;
}
