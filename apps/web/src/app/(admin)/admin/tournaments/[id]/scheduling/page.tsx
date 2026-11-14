import { PlannerView } from "@/components/admin/scheduling/planner-view";

export default async function AdminSchedulingPlannerPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <PlannerView tournamentId={id} />;
}
