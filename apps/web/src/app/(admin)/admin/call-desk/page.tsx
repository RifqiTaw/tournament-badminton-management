import { Suspense } from "react";

import { CallDeskView } from "@/components/admin/call-desk-view";
import { LoadingState } from "@/components/ui/states";

export default function CallDeskPage() {
  return (
    <Suspense fallback={<LoadingState label="Menyiapkan meja panggil…" />}>
      <CallDeskView />
    </Suspense>
  );
}
