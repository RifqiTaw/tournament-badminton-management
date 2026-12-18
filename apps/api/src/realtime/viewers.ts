/**
 * Who has a tournament's public pages open right now, from the realtime connections
 * following it. A connection follows a tournament while it is in at least one of its rooms
 * (the tournament, a category, a match); only anonymous connections count as viewers, so
 * admins, referees and court monitors stay out of the number. Kept in memory: the API runs
 * as one process, and a restart reconnects everyone, which counts them again.
 */
export interface ViewerCounter {
  /** Records a room joined; true when this is the connection's first room in that tournament. */
  join(socketId: string, room: string, tournamentId: string, counted: boolean): boolean;
  /** Records a room left; the tournament it no longer follows at all, if any. */
  leave(socketId: string, room: string): string | undefined;
  /** Forgets a closed connection; the tournaments it was following. */
  drop(socketId: string): string[];
  /** Viewers of a tournament right now. */
  count(tournamentId: string): number;
  /** Viewers over every tournament; one connection following two tournaments counts for each. */
  total(): number;
}

export function createViewerCounter(): ViewerCounter {
  const connections = new Map<string, { counted: boolean; rooms: Map<string, string> }>();
  const viewers = new Map<string, Set<string>>();

  const follows = (rooms: Map<string, string>, tournamentId: string) => [...rooms.values()].includes(tournamentId);
  const stopViewing = (socketId: string, tournamentId: string) => {
    const set = viewers.get(tournamentId);
    if (set === undefined) return;
    set.delete(socketId);
    if (set.size === 0) viewers.delete(tournamentId);
  };

  return {
    join(socketId, room, tournamentId, counted) {
      let connection = connections.get(socketId);
      if (connection === undefined) {
        connection = { counted, rooms: new Map() };
        connections.set(socketId, connection);
      }
      const first = !follows(connection.rooms, tournamentId);
      connection.rooms.set(room, tournamentId);
      if (first && connection.counted) {
        const set = viewers.get(tournamentId) ?? new Set<string>();
        set.add(socketId);
        viewers.set(tournamentId, set);
      }
      return first;
    },
    leave(socketId, room) {
      const connection = connections.get(socketId);
      const tournamentId = connection?.rooms.get(room);
      if (connection === undefined || tournamentId === undefined) return undefined;
      connection.rooms.delete(room);
      if (connection.rooms.size === 0) connections.delete(socketId);
      if (follows(connection.rooms, tournamentId)) return undefined;
      stopViewing(socketId, tournamentId);
      return tournamentId;
    },
    drop(socketId) {
      const connection = connections.get(socketId);
      if (connection === undefined) return [];
      connections.delete(socketId);
      const tournaments = [...new Set(connection.rooms.values())];
      for (const tournamentId of tournaments) stopViewing(socketId, tournamentId);
      return tournaments;
    },
    count(tournamentId) {
      return viewers.get(tournamentId)?.size ?? 0;
    },
    total() {
      let sum = 0;
      for (const set of viewers.values()) sum += set.size;
      return sum;
    },
  };
}
