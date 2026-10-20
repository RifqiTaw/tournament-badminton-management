import { ScorerMatchView } from "@/components/scorer/scorer-match-view";

export default async function ScorerMatchPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <ScorerMatchView matchId={id} />;
}
