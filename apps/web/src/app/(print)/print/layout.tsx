import type { Metadata } from "next";
import type { ReactNode } from "react";

import { ProtectedRoute } from "@/components/auth/protected-route";

export const metadata: Metadata = {
  title: "Cetak",
  robots: { index: false, follow: false },
};

/** Printable documents: admin-only, without the admin shell around them. */
export default function PrintLayout({ children }: { children: ReactNode }) {
  return <ProtectedRoute requireCommunityAdmin>{children}</ProtectedRoute>;
}
