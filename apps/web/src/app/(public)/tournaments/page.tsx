import { PageHeading } from "@/components/page-heading";
import { TournamentList } from "@/components/public/public-views";
import { publicApi } from "@/lib/api/public";
import { createServerApiClient } from "@/lib/api/server";

export const metadata = { title: "Turnamen" };
export const dynamic = "force-dynamic";

export default async function TournamentsPage() {
  const tournaments = await publicApi.tournaments(createServerApiClient());
  return (
    <>
      <PageHeading
        eyebrow="Publik"
        title="Turnamen bulu tangkis"
        description="Lihat jadwal, peserta, klasemen, bagan, dan hasil pertandingan tanpa perlu masuk."
      />
      <TournamentList tournaments={tournaments.data} />
    </>
  );
}
