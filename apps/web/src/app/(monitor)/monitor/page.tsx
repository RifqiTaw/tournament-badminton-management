import { Suspense } from "react";

import { CourtMonitor } from "@/components/monitor/court-monitor";
import { LoadingState } from "@/components/ui/states";

export default function MonitorPage() {
  return (
    <Suspense fallback={<LoadingState label="Menyiapkan monitor…" />}>
      <CourtMonitor />
    </Suspense>
  );
}
