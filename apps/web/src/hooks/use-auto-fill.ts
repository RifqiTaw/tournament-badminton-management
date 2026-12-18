'use client';

import { useCallback, useEffect, useState } from 'react';

const keyOf = (tournamentId: string) => `call-desk-auto-fill:${tournamentId}`;

/**
 * Whether this desk fills empty courts by itself, kept on this device for the tournament.
 * Off until someone switches it on, and off again on a device that never did.
 */
export function useAutoFill(tournamentId: string) {
  const [on, setOn] = useState(false);

  useEffect(() => {
    try {
      setOn(window.localStorage.getItem(keyOf(tournamentId)) === 'on');
    } catch {
      setOn(false);
    }
  }, [tournamentId]);

  const change = useCallback(
    (next: boolean) => {
      setOn(next);
      try {
        if (next) window.localStorage.setItem(keyOf(tournamentId), 'on');
        else window.localStorage.removeItem(keyOf(tournamentId));
      } catch {
        // Not kept across reloads; it still works until this page closes.
      }
    },
    [tournamentId],
  );

  return [on, change] as const;
}
