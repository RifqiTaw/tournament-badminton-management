import type { ReactNode } from 'react';

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  // The hint sits outside the <label> so it is not folded into the control's accessible name.
  return <div className="space-y-1.5"><label className="block space-y-1.5"><span className="text-sm font-medium text-slate-800">{label}</span>{children}</label>{hint && <p className="text-xs text-slate-500">{hint}</p>}</div>;
}

export const selectClassName = 'flex h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-950 shadow-sm outline-none focus:ring-2 focus:ring-emerald-500 disabled:opacity-50';
