'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { useAuth } from '@/components/auth/auth-provider';
import { Button } from '@/components/ui/button';

/**
 * Without this a court phone whose session ended looks frozen: it keeps taking taps
 * while every score is refused. Queued scores are sent once the referee signs in again.
 */
export function SessionExpiredBanner() {
  const { sessionExpired } = useAuth();
  const pathname = usePathname() ?? '/';
  if (!sessionExpired) return null;
  return (
    <div role="alert" className="sticky top-0 z-30 flex flex-wrap items-center justify-between gap-3 border-b-2 border-amber-500 bg-amber-100 px-4 py-3 text-amber-950 shadow-lg">
      <p className="min-w-0 flex-1 text-sm font-semibold">Sesi login di perangkat ini berakhir. Skor tetap tersimpan di sini, masuk lagi supaya terkirim.</p>
      <Button asChild>
        <Link href={`/login?next=${encodeURIComponent(pathname)}`}>Masuk lagi</Link>
      </Button>
    </div>
  );
}
