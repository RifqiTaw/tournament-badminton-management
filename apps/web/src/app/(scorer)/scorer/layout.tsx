import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";

import { ProtectedRoute } from "@/components/auth/protected-route";
import { ScorerSkeleton } from "@/components/shells/shell-skeletons";
import { ScorerServiceWorker } from "@/components/scorer/scorer-service-worker";
import { SessionExpiredBanner } from "@/components/scorer/session-expired-banner";
import { ScorerShell } from "@/components/shells/scorer-shell";

// Installable as its own app ("Tambahkan ke layar utama") that opens on /scorer.
export const metadata: Metadata = {
  manifest: "/scorer.webmanifest",
  appleWebApp: { capable: true, title: "Wasit", statusBarStyle: "default" },
  icons: { apple: "/scorer-icon-192.png" },
};

export const viewport: Viewport = {
  themeColor: "#047857",
};

export default function ScorerLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <ScorerServiceWorker />
      <ProtectedRoute skeleton={<ScorerSkeleton />}>
        <SessionExpiredBanner />
        <ScorerShell>{children}</ScorerShell>
      </ProtectedRoute>
    </>
  );
}
