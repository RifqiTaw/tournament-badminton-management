"use client";

import * as DialogPrimitive from "@radix-ui/react-dialog";
import { ArrowLeftRight, Undo2 } from "lucide-react";
import { useEffect, useState } from "react";

import { clock, useCountdown } from "@/components/scorer/rest-countdown";
import { cn } from "@/lib/utils";

/** The tap that scored the interval point may bounce: nothing here answers it this soon. */
export const POPUP_GUARD_MS = 700;

/**
 * The interval, as a pop-up: the referee is watching the court and missed the
 * strip under the cards. Only its buttons close it, so it is never dismissed unseen.
 */
export function IntervalPopup({
  score,
  seconds,
  changeEnds,
  canUndo,
  onContinue,
  onUndo,
}: {
  /** In screen order (left–right), like the court behind it. */
  score: string;
  seconds: number;
  changeEnds: boolean;
  canUndo: boolean;
  onContinue: () => void;
  onUndo: () => void;
}) {
  const left = useCountdown(seconds);
  const over = left === 0;
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setReady(true), POPUP_GUARD_MS);
    return () => clearTimeout(timer);
  }, []);
  const stay = (event: Event) => event.preventDefault();
  return (
    <DialogPrimitive.Root open>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-slate-950/60" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          onEscapeKeyDown={stay}
          onInteractOutside={stay}
          onOpenAutoFocus={stay}
          className="fixed left-1/2 top-1/2 z-50 max-h-[calc(100dvh-1rem)] w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-3xl bg-white p-5 text-center [@media(max-height:25rem)]:p-3 text-slate-900 shadow-2xl"
        >
          <DialogPrimitive.Title className="text-xl font-black uppercase tracking-wide">
            Interval
          </DialogPrimitive.Title>
          <p className="text-lg font-bold tabular-nums text-slate-600">{score}</p>
          <p
            aria-label={over ? "Waktu habis" : `Sisa ${left} detik`}
            className={cn("my-3 rounded-2xl py-3 font-black [@media(max-height:25rem)]:my-2 [@media(max-height:25rem)]:py-1.5 tabular-nums", over ? "bg-red-50 text-3xl text-red-700" : "bg-amber-50 text-6xl text-amber-950", "leading-none")}
          >
            {over ? "Waktu habis" : clock(left)}
          </p>
          {changeEnds ? (
            <div className="mb-3">
              <p className="flex items-center justify-center gap-2 font-black uppercase">
                <ArrowLeftRight aria-hidden="true" className="size-5" /> Pindah tempat
              </p>
              <p className="text-sm text-slate-600">Sisi di layar sudah ditukar otomatis.</p>
            </div>
          ) : null}
          <div className="flex flex-col gap-2">
            <button
              type="button"
              disabled={!ready}
              onClick={onContinue}
              className="min-h-14 rounded-2xl bg-brand-700 px-4 text-lg font-black text-white active:scale-[0.98]"
            >
              Lanjutkan main
            </button>
            {canUndo ? (
              <button
                type="button"
                disabled={!ready}
                onClick={onUndo}
                className="flex min-h-12 items-center justify-center gap-2 rounded-2xl border border-slate-300 px-4 font-semibold text-slate-800 active:scale-[0.98]"
              >
                <Undo2 aria-hidden="true" className="size-5" /> Urungkan poin terakhir
              </button>
            ) : null}
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
