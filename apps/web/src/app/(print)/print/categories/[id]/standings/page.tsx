import { StandingsPrint } from "@/components/print/standings-print";

export default async function PrintStandingsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <StandingsPrint categoryId={id} />;
}
