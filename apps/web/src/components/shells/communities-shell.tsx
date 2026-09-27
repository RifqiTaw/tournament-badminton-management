import Link from 'next/link';
import type { ReactNode } from 'react';

import { AccountMenu } from '@/components/auth/account-menu';

export function CommunitiesShell({ children }: { children: ReactNode }) {
  return <div className="min-h-screen bg-slate-50"><header className="sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur"><div className="mx-auto flex h-16 max-w-4xl items-center justify-between px-4 sm:px-6"><Link href="/communities" className="text-lg font-bold text-slate-950">CourtControl</Link><AccountMenu /></div></header><main className="mx-auto max-w-4xl p-4 sm:p-6 lg:p-8">{children}</main></div>;
}
