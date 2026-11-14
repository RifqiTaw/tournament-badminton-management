"use client";

import { useCallback, useRef, useState } from "react";

import { errorMessage } from "@/components/admin/feedback";
import { useToast } from "@/components/ui/toast";
import { ApiClientError } from "@/lib/api/client";

export function errorCode(error: unknown): string | null {
  return error instanceof ApiClientError ? error.code : null;
}

/** Codes that mean "the schedule moved on": the data is reloaded and the draft must be remade. */
export const STALE_CODES = new Set(["STALE_REVISION", "SCHEDULE_RUN_STALE"]);

/** The server's Indonesian message, plus what to do next for the scheduling-specific cases. */
export function plannerErrorMessage(error: unknown): string {
  const code = errorCode(error);
  const message = errorMessage(error);
  if (code === "STALE_REVISION") return `${message} Data terbaru sudah dimuat ulang; periksa lalu ulangi.`;
  return message;
}

/**
 * One planner write at a time. Failures stay inline (and toast where a host exists);
 * a stale revision reloads the planner without discarding what the admin typed.
 */
export function usePlannerMutation(refresh: () => Promise<void>) {
  const toast = useToast();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const busy = useRef(false);

  const run = useCallback(async <T,>(operation: () => Promise<T>, message: string): Promise<T | null> => {
    if (busy.current) return null;
    busy.current = true;
    setPending(true);
    setError(null);
    setSuccess(null);
    try {
      const value = await operation();
      if (message !== "") {
        if (toast) toast.notify("success", message);
        else setSuccess(message);
      }
      return value;
    } catch (cause) {
      const text = plannerErrorMessage(cause);
      setError(text);
      toast?.notify("error", text);
      if (STALE_CODES.has(errorCode(cause) ?? "")) await refresh();
      return null;
    } finally {
      busy.current = false;
      setPending(false);
    }
  }, [refresh, toast]);

  return { pending, error, success, run, clear: () => { setError(null); setSuccess(null); } };
}

export const CLASSIFICATION_LABEL = {
  NEWLY_SCHEDULED: "Jadwal baru",
  RESCHEDULED: "Dipindah",
  UNCHANGED: "Tetap",
  PRESERVED_LOCKED: "Dikunci",
  UNSCHEDULED: "Tidak terjadwal",
  CONFLICTED: "Bentrok",
} as const;

export const RUN_STATUS_LABEL = { DRAFT: "Draf", APPLIED: "Diterapkan", DISCARDED: "Dibuang" } as const;

export const MATCH_STATUS_LABEL = {
  SCHEDULED: "Terjadwal",
  READY: "Siap",
  IN_PROGRESS: "Berlangsung",
  COMPLETED: "Selesai",
  CANCELLED: "Dibatalkan",
} as const;
