import { Suspense } from "react";

import { ShuttlesView } from "@/components/admin/shuttles-view";
import { LoadingState } from "@/components/ui/states";

export default function ShuttlesPage() {
  return (
    <Suspense fallback={<LoadingState label="Menyiapkan rekap kok…" />}>
      <ShuttlesView />
    </Suspense>
  );
}
