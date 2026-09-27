'use client';

import Link from 'next/link';
import type { ReactNode } from 'react';

import { LoadingState } from '@/components/ui/states';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

import { useAuth } from './auth-provider';

export function ProtectedRoute({ requireCommunityAdmin, children }: { requireCommunityAdmin?: boolean; children: ReactNode }) {
  const { status, communities, communitiesStatus } = useAuth();

  if (status === 'loading') return <main className="mx-auto max-w-xl p-6"><LoadingState label="Restoring session…" /></main>;
  if (status === 'anonymous') {
    return <AccessMessage title="Sign in required" description="This workspace is available only to authenticated tournament staff." action="Sign in" href="/login" />;
  }
  if (requireCommunityAdmin) {
    if (communitiesStatus !== 'ready') return <main className="mx-auto max-w-xl p-6"><LoadingState label="Loading your communities…" /></main>;
    const hasAdminCommunity = communities.some((community) => community.role === 'OWNER' || community.role === 'ADMIN');
    if (!hasAdminCommunity) {
      return <AccessMessage title="No admin community yet" description="You need to own or administer a community before you can open the admin workspace. Create or join one to continue." action="Go to communities" href="/communities" />;
    }
  }
  return children;
}

function AccessMessage({ title, description, action, href }: { title: string; description: string; action: string; href: string }) {
  return <main className="grid min-h-screen place-items-center bg-slate-50 p-6"><Card className="w-full max-w-md"><CardHeader><CardTitle>{title}</CardTitle><CardDescription>{description}</CardDescription></CardHeader><CardContent><Button asChild className="w-full"><Link href={href}>{action}</Link></Button></CardContent></Card></main>;
}
