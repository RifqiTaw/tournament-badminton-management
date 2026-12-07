import { Suspense } from "react";

import { ParticipantImportView } from "@/components/admin/participant-import-view";
import { LoadingState } from "@/components/ui/states";

export default function ParticipantImportPage() {
  return (
    <Suspense fallback={<LoadingState label="Menyiapkan impor peserta…" />}>
      <ParticipantImportView />
    </Suspense>
  );
}
