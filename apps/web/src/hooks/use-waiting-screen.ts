"use client";

import type { TournamentLogo } from "@tournament/contracts";
import { useEffect, useRef, useState } from "react";

import { useAuth } from "@/components/auth/auth-provider";
import { useRealtime } from "@/components/realtime/realtime-provider";
import { scorerApi } from "@/lib/api/scorer";

const REFRESH_MS = 5 * 60_000;

export interface WaitingScreenInfo {
  tournamentName: string | null;
  courtName: string | null;
  logos: TournamentLogo[];
}

/**
 * What a waiting court shows besides its next match: the tournament, the court and the
 * logos. Failures stay quiet (the screen works without them); a picture is read once.
 */
export function useWaitingScreen(
  tournamentId: string,
  courtId: string,
  enabled: boolean,
): WaitingScreenInfo {
  const { api } = useAuth();
  const { subscribe } = useRealtime();
  const [info, setInfo] = useState<WaitingScreenInfo>({
    tournamentName: null,
    courtName: null,
    logos: [],
  });
  const pictures = useRef(new Map<string, TournamentLogo>());
  const subscribeRef = useRef(subscribe);
  subscribeRef.current = subscribe;

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let latest = 0;
    const load = async () => {
      const ticket = ++latest;
      const current = () => !cancelled && ticket === latest;
      const names = scorerApi.courts(api).then((page) => {
        const tournament = page.data.find((item) => item.id === tournamentId);
        if (!current() || !tournament) return;
        const courtName =
          tournament.courts.find((court) => court.id === courtId)?.name ?? null;
        setInfo((known) => ({
          ...known,
          tournamentName: tournament.name,
          courtName,
        }));
      });
      const logos = scorerApi.logos(api, tournamentId).then(async (page) => {
        const read = await Promise.all(
          page.data.map(async ({ id }) => {
            const known = pictures.current.get(id);
            if (known) return known;
            const logo = await scorerApi
              .logo(api, tournamentId, id)
              .catch(() => null);
            if (logo) pictures.current.set(id, logo);
            return logo;
          }),
        );
        if (current())
          setInfo((known) => ({
            ...known,
            logos: read.filter((logo) => logo !== null),
          }));
      });
      await Promise.allSettled([names, logos]);
    };
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    const unsubscribe = subscribeRef.current(
      { scope: "TOURNAMENT", id: tournamentId },
      (event) => {
        if (event.type === "tournament.changed") void load();
      },
    );
    return () => {
      cancelled = true;
      clearInterval(timer);
      unsubscribe();
    };
  }, [api, courtId, enabled, tournamentId]);

  return info;
}
