import { ClipboardList, Trophy, Users } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { AccountMenu } from '@/components/auth/account-menu';
import { Button } from '@/components/ui/button';

export function ScorerShell({ children }: { children: ReactNode }) {
  return <div className="min-h-screen bg-slate-100 pb-20"><header className="sticky top-0 z-20 border-b border-slate-200 bg-white"><div className="mx-auto flex h-16 max-w-5xl items-center justify-between gap-2 px-4"><div><div className="flex items-center gap-2"><p className="font-bold">Meja pencatat skor</p></div><p className="text-xs text-slate-500">Skor langsung tersimpan ke server</p></div><div className="flex items-center gap-2"><Button asChild size="sm" variant="outline"><Link href="/communities"><Users className="size-4" />Komunitas</Link></Button><AccountMenu /></div></div></header><main className="mx-auto max-w-5xl p-4 sm:p-6">{children}</main><nav aria-label="Navigasi pencatat skor" className="fixed inset-x-0 bottom-0 z-20 grid grid-cols-3 border-t border-slate-200 bg-white px-2 py-2 sm:left-1/2 sm:max-w-sm sm:-translate-x-1/2 sm:rounded-t-2xl sm:border-x"><Link href="/scorer" className="flex min-h-12 flex-col items-center justify-center gap-1 rounded-lg text-xs font-medium text-slate-600 hover:bg-slate-100"><ClipboardList className="size-5" />Tugas saya</Link><Link href="/communities" className="flex min-h-12 flex-col items-center justify-center gap-1 rounded-lg text-xs font-medium text-slate-600 hover:bg-slate-100"><Users className="size-5" />Komunitas</Link><Link href="/tournaments" className="flex min-h-12 flex-col items-center justify-center gap-1 rounded-lg text-xs font-medium text-slate-600 hover:bg-slate-100"><Trophy className="size-5" />Publik</Link></nav></div>;
}
