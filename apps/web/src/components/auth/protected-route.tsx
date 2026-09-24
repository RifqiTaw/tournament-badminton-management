'use client';

import type { UserRole } from '@tournament/contracts';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { LoadingState } from '@/components/ui/states';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

import { useAuth } from './auth-provider';

export function ProtectedRoute({ allowedRoles, children }: { allowedRoles: readonly UserRole[]; children: ReactNode }) {
  const { role, status } = useAuth();

  if (status === 'loading') return <main className="mx-auto max-w-xl p-6"><LoadingState label="Restoring session…" /></main>;
  if (status === 'anonymous') {
    return <AccessMessage title="Sign in required" description="This workspace is available only to authenticated tournament staff." action="Sign in" href="/login" />;
  }
  if (!allowedRoles.includes(role as UserRole)) {
    return <AccessMessage title="Access denied" description="Your account does not have permission to open this workspace." action="Open scorer workspace" href="/scorer" />;
  }
  return children;
}

function AccessMessage({ title, description, action, href }: { title: string; description: string; action: string; href: string }) {
  return <main className="grid min-h-screen place-items-center bg-slate-50 p-6"><Card className="w-full max-w-md"><CardHeader><CardTitle>{title}</CardTitle><CardDescription>{description}</CardDescription></CardHeader><CardContent><Button asChild className="w-full"><Link href={href}>{action}</Link></Button></CardContent></Card></main>;
}
