'use client';

import { CalendarDays, LayoutDashboard, ListChecks, MapPin, Trophy, UserRound, Users, UsersRound } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { AccountMenu } from '@/components/auth/account-menu';
import { useAuth } from '@/components/auth/auth-provider';
import { Button } from '@/components/ui/button';

const navigation = [
  { href: '/admin', label: 'Dasbor', icon: LayoutDashboard },
  { href: '/admin/tournaments', label: 'Turnamen', icon: Trophy },
  { href: '/admin/players', label: 'Pemain', icon: UserRound },
  { href: '/admin/teams', label: 'Tim', icon: UsersRound },
  { href: '/admin/registrations', label: 'Pendaftaran', icon: CalendarDays },
  { href: '/admin/matches', label: 'Pertandingan', icon: ListChecks },
  { href: '/admin/courts', label: 'Lapangan', icon: MapPin },
] as const;

export function AdminShell({ children }: { children: ReactNode }) {
  const { currentCommunity } = useAuth();
  return <div className="min-h-screen bg-slate-50 lg:grid lg:grid-cols-[250px_1fr]"><aside className="hidden border-r border-slate-200 bg-slate-950 px-4 py-6 text-white lg:block"><Link href="/admin" className="px-3 text-lg font-bold">CourtControl</Link><p className="px-3 text-xs text-slate-400">Operasional turnamen</p><nav aria-label="Navigasi admin" className="mt-8 space-y-1">{navigation.map(({ href, label, icon: Icon }) => <Link key={href} href={href} className="flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm text-slate-300 hover:bg-white/10 hover:text-white"><Icon className="size-4" />{label}</Link>)}</nav></aside><div className="min-w-0"><header className="sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur"><div className="flex h-16 items-center justify-between px-4 sm:px-6"><div><p className="font-semibold text-slate-950">Halaman admin</p><p className="text-xs text-slate-500">{currentCommunity ? <>Komunitas: <span className="font-medium text-slate-700">{currentCommunity.name}</span></> : "Belum memilih komunitas"}</p></div><div className="flex items-center gap-2"><Button asChild size="sm" variant="outline"><Link href="/communities"><Users className="size-4" />Komunitas</Link></Button><AccountMenu /></div></div><nav aria-label="Navigasi admin (ponsel)" className="flex gap-1 overflow-x-auto border-t border-slate-100 px-3 py-2 lg:hidden">{navigation.map(({ href, label }) => <Link key={href} href={href} className="whitespace-nowrap rounded-md px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100">{label}</Link>)}</nav></header><main className="p-4 sm:p-6 lg:p-8">{children}</main></div></div>;
}
