import type { ReactNode } from "react";

import { ProtectedRoute } from "@/components/auth/protected-route";
import { AdminShell } from "@/components/shells/admin-shell";

export default function AdminLayout({ children }: { children: ReactNode }) {
  return (
    <ProtectedRoute requireCommunityAdmin>
      <AdminShell>{children}</AdminShell>
    </ProtectedRoute>
  );
}
