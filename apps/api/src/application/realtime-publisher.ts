export interface RealtimePublisher {
  tournamentChanged(tournamentId: string): Promise<void>;
  categoryChanged(categoryId: string): Promise<void>;
  matchChanged(matchId: string): Promise<void>;
}

export const noOpRealtimePublisher: RealtimePublisher = {
  tournamentChanged: async () => undefined,
  categoryChanged: async () => undefined,
  matchChanged: async () => undefined,
};

/**
 * Application/HTTP code always awaits realtime publication after a commit. Socket.IO
 * failures must never turn an already-committed write into a failed HTTP response, so
 * this wraps any publisher implementation with a catch-and-log guarantee at the
 * interface boundary rather than trusting every implementation to do it internally.
 */
export function withSafeRealtimePublisher(publisher: RealtimePublisher): RealtimePublisher {
  const guard = (publish: () => Promise<void>): Promise<void> =>
    publish().catch((error: unknown) => {
      console.error('Realtime publication failed', error);
    });
  return {
    tournamentChanged: (tournamentId) => guard(() => publisher.tournamentChanged(tournamentId)),
    categoryChanged: (categoryId) => guard(() => publisher.categoryChanged(categoryId)),
    matchChanged: (matchId) => guard(() => publisher.matchChanged(matchId)),
  };
}
