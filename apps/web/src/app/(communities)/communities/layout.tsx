import type { ReactNode } from 'react';

import { ProtectedRoute } from '@/components/auth/protected-route';
import { CommunitiesSkeleton } from '@/components/shells/shell-skeletons';
import { CommunitiesShell } from '@/components/shells/communities-shell';

export default function CommunitiesLayout({ children }: { children: ReactNode }) {
  return <ProtectedRoute skeleton={<CommunitiesSkeleton />}><CommunitiesShell>{children}</CommunitiesShell></ProtectedRoute>;
}
