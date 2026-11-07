import { CategoriesView } from "@/components/admin/categories-view";

export default async function AdminCategoriesPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <CategoriesView tournamentId={id} />;
}
