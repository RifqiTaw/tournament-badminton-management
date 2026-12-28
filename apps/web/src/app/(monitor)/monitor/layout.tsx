import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";

import { ProtectedRoute } from "@/components/auth/protected-route";
import { MonitorSkeleton } from "@/components/shells/shell-skeletons";

export const metadata: Metadata = { title: "Monitor lapangan" };

/** Dark already: keeps a TV's automatic dark mode from recolouring the board and the logo plates. */
export const viewport: Viewport = { colorScheme: "dark" };

/** A courtside screen: signed in like the court phones, but with no app chrome. */
export default function MonitorLayout({ children }: { children: ReactNode }) {
  return <ProtectedRoute skeleton={<MonitorSkeleton />}>{children}</ProtectedRoute>;
}
