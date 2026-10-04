import Link from 'next/link';

import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/states';

export default function NotFound() {
  return <main className="mx-auto max-w-2xl space-y-4 p-6"><EmptyState title="Halaman tidak ditemukan" description="Halaman yang dicari tidak ada atau sudah tidak tersedia." /><Button asChild><Link href="/tournaments">Lihat turnamen</Link></Button></main>;
}
