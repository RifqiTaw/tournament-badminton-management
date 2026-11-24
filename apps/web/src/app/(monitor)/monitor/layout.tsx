import type { Metadata } from "next";
import type { ReactNode } from "react";

import { ProtectedRoute } from "@/components/auth/protected-route";

export const metadata: Metadata = { title: "Monitor lapangan" };

/** A courtside screen: signed in like the court phones, but with no app chrome. */
export default function MonitorLayout({ children }: { children: ReactNode }) {
  return <ProtectedRoute>{children}</ProtectedRoute>;
}
