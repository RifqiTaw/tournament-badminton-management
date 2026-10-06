import { Globe } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { AccountMenu } from '@/components/auth/account-menu';
import { BrandLogo } from '@/components/brand-logo';

export function CommunitiesShell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col bg-stone-100">
      <header className="sticky top-0 z-30 border-b border-slate-200/70 bg-white/80 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
          <BrandLogo href="/communities" />
          <div className="flex items-center gap-1">
            <Link
              href="/tournaments"
              className="hidden items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-950 sm:inline-flex"
            >
              <Globe className="size-4" />
              Turnamen publik
            </Link>
            <AccountMenu />
          </div>
        </div>
      </header>
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6 sm:py-10">{children}</main>
      <footer className="border-t border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 px-4 py-5 text-xs text-slate-500 sm:px-6">
          <p>© {new Date().getFullYear()} CourtControl</p>
          <p>Ruang kerja panitia turnamen</p>
        </div>
      </footer>
    </div>
  );
}
