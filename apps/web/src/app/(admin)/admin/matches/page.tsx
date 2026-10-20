import { Suspense } from "react";

import { MatchesView } from "@/components/admin/matches-view";
import { LoadingState } from "@/components/ui/states";

export default function AdminMatchesPage() {
  return (
    <Suspense
      fallback={<LoadingState label="Menyiapkan daftar pertandingan…" />}
    >
      <MatchesView />
    </Suspense>
  );
}
