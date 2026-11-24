import { Suspense } from "react";

import { ScheduleImportView } from "@/components/admin/schedule-import-view";
import { LoadingState } from "@/components/ui/states";

export default function ScheduleImportPage() {
  return (
    <Suspense fallback={<LoadingState label="Menyiapkan impor jadwal…" />}>
      <ScheduleImportView />
    </Suspense>
  );
}
