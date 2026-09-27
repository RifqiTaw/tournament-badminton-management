import { PageHeading } from "@/components/page-heading";
import { TournamentList } from "@/components/public/public-views";
import { publicApi } from "@/lib/api/public";
import { createServerApiClient } from "@/lib/api/server";

export const metadata = { title: "Tournaments" };
export const dynamic = "force-dynamic";

export default async function TournamentsPage() {
  const tournaments = await publicApi.tournaments(createServerApiClient());
  return (
    <>
      <PageHeading
        eyebrow="Public"
        title="Badminton tournaments"
        description="Browse published schedules, participants, standings, brackets, and results without signing in."
      />
      <TournamentList tournaments={tournaments.data} />
    </>
  );
}
