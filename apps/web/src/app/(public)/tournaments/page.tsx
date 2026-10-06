import {
  TournamentList,
  TournamentsHero,
} from "@/components/public/public-views";
import { publicApi } from "@/lib/api/public";
import { createServerApiClient } from "@/lib/api/server";

export const metadata = { title: "Turnamen" };
export const dynamic = "force-dynamic";

export default async function TournamentsPage() {
  const tournaments = await publicApi.tournaments(createServerApiClient());
  return (
    <>
      <TournamentsHero tournaments={tournaments.data} />
      <TournamentList tournaments={tournaments.data} />
    </>
  );
}
