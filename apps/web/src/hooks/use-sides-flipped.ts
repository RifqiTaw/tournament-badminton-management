'use client';

import { useEffect, useState } from 'react';

/**
 * The referee's own flip of the screen, on top of the changes of ends the screen follows
 * by itself (`endChanges`): for a match that started the other way round, or to put it
 * right. Kept per match on this phone. (v1 stored the whole flip, made by hand after each
 * game; it is not read, or it would now be applied twice.)
 */
export function useSidesFlipped(matchId: string) {
  const key = `scorer-sides.v2.${matchId}`;
  const [flipped, setFlipped] = useState(false);
  useEffect(() => {
    try {
      setFlipped(window.localStorage.getItem(key) === "1");
    } catch {
      // Without storage the screen simply starts home-left.
    }
  }, [key]);
  const toggle = () =>
    setFlipped((current) => {
      const next = !current;
      try {
        if (next) window.localStorage.setItem(key, "1");
        else window.localStorage.removeItem(key);
      } catch {
        // A flip that is not remembered still works on screen.
      }
      return next;
    });
  return [flipped, toggle] as const;
}
