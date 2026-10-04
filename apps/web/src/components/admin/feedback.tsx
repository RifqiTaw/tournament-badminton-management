'use client';

import { AlertCircle, CheckCircle2 } from 'lucide-react';

import { ApiClientError, ApiContractError, ApiNetworkError } from '@/lib/api/client';

/** What went wrong, in Indonesian. The server already words its errors for organisers. */
export function errorMessage(error: unknown): string {
  if (error instanceof ApiClientError) return error.message;
  if (error instanceof ApiNetworkError) return error.message;
  // A contract mismatch is a version problem between web and API, not the organiser's doing.
  if (error instanceof ApiContractError) return 'Data dari server tidak sesuai format yang diharapkan. Muat ulang halaman; jika masih terjadi, hubungi admin sistem.';
  if (error instanceof Error) return error.message;
  return 'Terjadi kesalahan tak terduga.';
}

export function Feedback({ error, success }: { error?: string | null; success?: string | null }) {
  if (error) return <div role="alert" className="flex gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800"><AlertCircle className="mt-0.5 size-4 shrink-0" />{error}</div>;
  if (success) return <div role="status" className="flex gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800"><CheckCircle2 className="mt-0.5 size-4 shrink-0" />{success}</div>;
  return null;
}
