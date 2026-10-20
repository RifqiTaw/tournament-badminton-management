import { Suspense } from "react";

import { MatchDetailView } from "@/components/admin/match-detail-view";
import { LoadingState } from "@/components/ui/states";

export default async function AdminMatchDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return (
    <Suspense fallback={<LoadingState label="Menyiapkan pertandingan…" />}>
      <MatchDetailView matchId={id} />
    </Suspense>
  );
}
