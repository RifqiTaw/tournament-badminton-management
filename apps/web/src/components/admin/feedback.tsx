'use client';

import { AlertCircle, CheckCircle2 } from 'lucide-react';

import { ApiClientError, ApiContractError, ApiNetworkError } from '@/lib/api/client';

export function errorMessage(error: unknown): string {
  if (error instanceof ApiClientError) return `${error.message} (${error.code})`;
  if (error instanceof ApiNetworkError) return `${error.message} (${error.code})`;
  if (error instanceof ApiContractError) return error.message;
  if (error instanceof Error) return error.message;
  return 'An unexpected error occurred.';
}

export function Feedback({ error, success }: { error?: string | null; success?: string | null }) {
  if (error) return <div role="alert" className="flex gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800"><AlertCircle className="mt-0.5 size-4 shrink-0" />{error}</div>;
  if (success) return <div role="status" className="flex gap-2 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800"><CheckCircle2 className="mt-0.5 size-4 shrink-0" />{success}</div>;
  return null;
}
