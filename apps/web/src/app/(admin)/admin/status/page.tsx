import { Suspense } from "react";

import { ServerStatusView } from "@/components/admin/server-status-view";
import { LoadingState } from "@/components/ui/states";

export default function ServerStatusPage() {
  return (
    <Suspense fallback={<LoadingState label="Memeriksa server…" />}>
      <ServerStatusView />
    </Suspense>
  );
}
