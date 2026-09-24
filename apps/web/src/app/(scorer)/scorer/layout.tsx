import type { ReactNode } from 'react';

import { ProtectedRoute } from '@/components/auth/protected-route';
import { ScorerShell } from '@/components/shells/scorer-shell';

export default function ScorerLayout({ children }: { children: ReactNode }) {
  return <ProtectedRoute allowedRoles={['ADMIN', 'SCORER']}><ScorerShell>{children}</ScorerShell></ProtectedRoute>;
}
