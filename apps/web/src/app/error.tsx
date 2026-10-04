'use client';

import { Button } from '@/components/ui/button';
import { ErrorState } from '@/components/ui/states';

export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <main className="mx-auto max-w-2xl space-y-4 p-6"><ErrorState /><Button onClick={reset}>Coba lagi</Button></main>;
}
