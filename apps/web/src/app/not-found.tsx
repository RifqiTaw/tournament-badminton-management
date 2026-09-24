import Link from 'next/link';

import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/states';

export default function NotFound() {
  return <main className="mx-auto max-w-2xl space-y-4 p-6"><EmptyState title="Page not found" description="The requested page does not exist or is no longer available." /><Button asChild><Link href="/tournaments">Browse tournaments</Link></Button></main>;
}
