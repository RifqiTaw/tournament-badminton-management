"use client";

import type { ScorerShuttles } from "@tournament/contracts";
import { useCallback, useEffect, useRef, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { ApiClientError } from "@/lib/api/client";
import { scorerApi } from "@/lib/api/scorer";

const RETRY_MS = 5_000;
const key = (matchId: string) => `scorer-shuttles.v1.${matchId}`;

function readPending(matchId: string): number | null {
  try {
    const raw = window.localStorage.getItem(key(matchId));
    const value = raw === null ? NaN : Number(raw);
    return Number.isInteger(value) && value >= 0 ? value : null;
  } catch {
    return null;
  }
}

function writePending(matchId: string, value: number | null) {
  try {
    if (value === null) window.localStorage.removeItem(key(matchId));
    else window.localStorage.setItem(key(matchId), String(value));
  } catch {
    // Without storage the count still goes out while the page stays open.
  }
}

/** Refusals that sending again will not fix: the desk validated the count, or the match is not live here. */
const final = (error: unknown) => error instanceof ApiClientError && error.status >= 400 && error.status < 500 && error.status !== 401 && error.status !== 429;

/**
 * The shuttles used in a match, counted on the referee's phone. The count is kept on the
 * phone first and sent as a total, so a tap made without a connection goes out later and
 * a resend is harmless.
 */
export function useShuttleCount(matchId: string, live: boolean) {
  const { api } = useAuth();
  const [info, setInfo] = useState<ScorerShuttles | null>(null);
  const [count, setCount] = useState<number | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sending = useRef(false);

  const flush = useCallback(async () => {
    const value = readPending(matchId);
    if (value === null || sending.current) return;
    sending.current = true;
    try {
      const saved = await scorerApi.setShuttles(api, matchId, value);
      // A newer tap made while this one was on its way stays pending.
      if (readPending(matchId) === value) {
        writePending(matchId, null);
        setPending(false);
        setCount(saved.used);
      }
      setInfo(saved);
      setError(null);
    } catch (failure) {
      if (final(failure)) {
        writePending(matchId, null);
        setPending(false);
        setError(failure instanceof Error ? failure.message : "Jumlah kok tidak bisa disimpan.");
        try {
          const fresh = await scorerApi.shuttles(api, matchId);
          setInfo(fresh);
          setCount(fresh.used);
        } catch {
          // The next load shows the server's count.
        }
      } else {
        setError("Jumlah kok belum terkirim. Dikirim otomatis begitu tersambung.");
      }
    } finally {
      sending.current = false;
    }
  }, [api, matchId]);

  // Load the count; a count this phone has not sent yet wins over the server's.
  useEffect(() => {
    let cancelled = false;
    scorerApi.shuttles(api, matchId).then(
      (loaded) => {
        if (cancelled) return;
        setInfo(loaded);
        const unsent = readPending(matchId);
        setCount(unsent ?? loaded.used);
        setPending(unsent !== null);
        if (unsent !== null) void flush();
      },
      () => {
        if (cancelled) return;
        const unsent = readPending(matchId);
        if (unsent !== null) {
          setCount(unsent);
          setPending(true);
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [api, matchId, live, flush]);

  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => void flush(), RETRY_MS);
    const online = () => void flush();
    window.addEventListener("online", online);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", online);
    };
  }, [pending, flush]);

  const set = useCallback(
    (next: number) => {
      const value = Math.min(99, Math.max(1, next));
      setCount(value);
      setPending(true);
      writePending(matchId, value);
      void flush();
    },
    [matchId, flush],
  );

  const current = count ?? info?.used ?? 1;
  return {
    /** Null until the server says whether this tournament counts shuttles. */
    enabled: info?.enabled ?? false,
    verified: info?.verified ?? false,
    count: Math.max(current, 1),
    freePerMatch: info?.freePerMatch ?? 0,
    pending,
    error,
    add: () => set(current + 1),
    remove: () => set(current - 1),
  };
}
