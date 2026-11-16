import { TournamentDetailView } from "@/components/admin/tournament-detail-view";

export default async function AdminTournamentDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <TournamentDetailView tournamentId={id} />;
}
