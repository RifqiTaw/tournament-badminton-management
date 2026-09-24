'use client';

import { LogOut, UserRound } from 'lucide-react';
import { useRouter } from 'next/navigation';

import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';

import { useAuth } from './auth-provider';

export function AccountMenu() {
  const { logout, user } = useAuth();
  const router = useRouter();
  return <DropdownMenu><DropdownMenuTrigger asChild><Button variant="outline" size="sm"><UserRound className="size-4" /><span className="hidden sm:inline">{user?.fullName ?? 'Account'}</span></Button></DropdownMenuTrigger><DropdownMenuContent align="end"><div className="px-3 py-2 text-xs text-slate-500">{user?.email}</div><DropdownMenuSeparator /><DropdownMenuItem onSelect={() => { void logout().then(() => router.push('/login')); }}><LogOut className="mr-2 size-4" />Log out</DropdownMenuItem></DropdownMenuContent></DropdownMenu>;
}
