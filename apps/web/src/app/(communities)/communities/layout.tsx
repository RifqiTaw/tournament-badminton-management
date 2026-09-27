import type { ReactNode } from 'react';

import { ProtectedRoute } from '@/components/auth/protected-route';
import { CommunitiesShell } from '@/components/shells/communities-shell';

export default function CommunitiesLayout({ children }: { children: ReactNode }) {
  return <ProtectedRoute><CommunitiesShell>{children}</CommunitiesShell></ProtectedRoute>;
}
