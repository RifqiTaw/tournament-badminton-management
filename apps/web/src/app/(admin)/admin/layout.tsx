import type { ReactNode } from "react";

import { ProtectedRoute } from "@/components/auth/protected-route";
import { AdminSkeleton } from "@/components/shells/shell-skeletons";
import { AdminShell } from "@/components/shells/admin-shell";

export default function AdminLayout({ children }: { children: ReactNode }) {
  return (
    <ProtectedRoute requireCommunityAdmin skeleton={<AdminSkeleton />}>
      <AdminShell>{children}</AdminShell>
    </ProtectedRoute>
  );
}
