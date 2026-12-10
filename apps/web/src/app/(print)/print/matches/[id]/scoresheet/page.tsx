import { ScoresheetPrint } from "@/components/print/scoresheet-print";

export default async function PrintScoresheetPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <ScoresheetPrint matchId={id} />;
}
