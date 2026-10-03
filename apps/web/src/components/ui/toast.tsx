'use client';

import { AlertCircle, CheckCircle2, X } from 'lucide-react';
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';

import { cn } from '@/lib/utils';

export type ToastKind = 'success' | 'error';

interface ToastItem {
  readonly id: number;
  readonly kind: ToastKind;
  readonly message: string;
}

interface ToastApi {
  notify: (kind: ToastKind, message: string) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

const DURATION_MS: Record<ToastKind, number> = { success: 4000, error: 8000 };

/** App-wide notifications. Admin mutations report success and failure here automatically. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(0);

  const dismiss = useCallback((id: number) => setItems((current) => current.filter((item) => item.id !== id)), []);
  const notify = useCallback((kind: ToastKind, message: string) => {
    nextId.current += 1;
    const id = nextId.current;
    setItems((current) => [...current.slice(-3), { id, kind, message }]);
    setTimeout(() => dismiss(id), DURATION_MS[kind]);
  }, [dismiss]);
  const api = useMemo(() => ({ notify }), [notify]);

  return <ToastContext.Provider value={api}>
    {children}
    <div aria-live="polite" className="pointer-events-none fixed right-4 top-4 z-[100] flex w-[min(92vw,380px)] flex-col gap-2">
      {items.map((item) => <div
        key={item.id}
        role="status"
        className={cn(
          'pointer-events-auto flex items-start gap-2 rounded-xl border p-3 text-sm shadow-lg',
          item.kind === 'success' ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-red-200 bg-red-50 text-red-900',
        )}
      >
        {item.kind === 'success' ? <CheckCircle2 className="mt-0.5 size-4 shrink-0" /> : <AlertCircle className="mt-0.5 size-4 shrink-0" />}
        <p className="flex-1">{item.message}</p>
        <button type="button" aria-label="Dismiss notification" className="rounded p-0.5 opacity-60 hover:opacity-100" onClick={() => dismiss(item.id)}><X className="size-3.5" /></button>
      </div>)}
    </div>
  </ToastContext.Provider>;
}

/** Null outside a provider (e.g. isolated component tests), so callers degrade to inline feedback. */
export function useToast(): ToastApi | null {
  return useContext(ToastContext);
}
