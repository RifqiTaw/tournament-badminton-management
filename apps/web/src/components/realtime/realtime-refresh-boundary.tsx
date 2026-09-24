'use client';

import type { RealtimeSubscription } from '@tournament/contracts';
import { useRouter } from 'next/navigation';
import type { ReactNode } from 'react';

import { useRealtimeInvalidation } from '@/hooks/use-realtime-invalidation';

export function RealtimeRefreshBoundary({
  children,
  subscription,
  revision,
}: {
  children: ReactNode;
  subscription: RealtimeSubscription;
  revision?: number;
}) {
  const router = useRouter();
  useRealtimeInvalidation(subscription, () => router.refresh(), revision);
  return children;
}
