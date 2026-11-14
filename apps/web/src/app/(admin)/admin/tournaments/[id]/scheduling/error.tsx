"use client";

import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/states";

/** Keeps a rendering failure inside the planner instead of taking down the admin shell. */
export default function SchedulingPlannerError({ retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return (
    <div className="space-y-4">
      <ErrorState title="Perencana jadwal gagal ditampilkan" description="Jadwal yang terbit tidak terpengaruh. Coba muat ulang perencana." />
      <Button onClick={() => retry()}>Coba lagi</Button>
    </div>
  );
}
