import type { ReactNode } from "react";

import { PublicShell } from "@/components/shells/public-shell";

export default function TournamentsLayout({
  children,
}: {
  children: ReactNode;
}) {
  return <PublicShell>{children}</PublicShell>;
}
