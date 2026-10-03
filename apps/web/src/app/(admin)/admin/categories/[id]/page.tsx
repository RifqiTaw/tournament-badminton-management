import { CategoryDetailView } from "@/components/admin/category-detail-view";

export default async function AdminCategoryDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <CategoryDetailView categoryId={id} />;
}
