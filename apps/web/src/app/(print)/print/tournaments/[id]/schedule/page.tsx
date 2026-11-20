import { Suspense } from "react";

import { SchedulePrint } from "@/components/print/schedule-print";
import { LoadingState } from "@/components/ui/states";

export default async function PrintSchedulePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <Suspense fallback={<LoadingState label="Menyiapkan jadwal…" />}>
      <SchedulePrint tournamentId={id} />
    </Suspense>
  );
}
