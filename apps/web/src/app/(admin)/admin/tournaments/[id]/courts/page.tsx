import { CourtsView } from "@/components/admin/courts-view";

export default async function AdminCourtsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <CourtsView tournamentId={id} />;
}
