import { TournamentDetailView } from "@/components/admin/tournament-detail-view";

export default async function AdminTournamentDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <TournamentDetailView tournamentId={id} />;
}

// http://localhost:3005/admin/categories/01a0e8d6-2cc3-7264-9bdc-fc33d0cc4b0a