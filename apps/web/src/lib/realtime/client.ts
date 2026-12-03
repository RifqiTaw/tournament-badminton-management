import {
  REALTIME_CHANGE_EVENT,
  REALTIME_SUBSCRIBE_EVENT,
  REALTIME_UNSUBSCRIBE_EVENT,
  REALTIME_VIEWERS_EVENT,
  realtimeChangeEventSchema,
  realtimeViewersSchema,
  realtimeRoomName,
  type RealtimeChangeEvent,
  type RealtimePulse,
  type RealtimeSubscription,
  type RealtimeSubscriptionAck,
} from '@tournament/contracts';
import { io, type Socket } from 'socket.io-client';

interface ServerEvents {
  [REALTIME_CHANGE_EVENT]: (event: unknown) => void;
  [REALTIME_VIEWERS_EVENT]: (viewers: unknown) => void;
}

interface ClientEvents {
  [REALTIME_SUBSCRIBE_EVENT]: (
    subscription: RealtimeSubscription,
    acknowledge: (response: RealtimeSubscriptionAck) => void,
  ) => void;
  [REALTIME_UNSUBSCRIBE_EVENT]: (subscription: RealtimeSubscription) => void;
}

type RealtimeSocket = Socket<ServerEvents, ClientEvents>;
type Listener = (event: RealtimeChangeEvent) => void;
type Status = 'connected' | 'disconnected';

/** Asks the server what changed after `cursor` (null: just report where things stand). */
export type PulseFetcher = (cursor: { boot: string; seq: number } | null) => Promise<RealtimePulse>;

/** How often a screen without a connection asks; each ask is one tiny request. */
export const PULSE_INTERVAL_MS = 2_000;
/** The longest wait between asks while the server cannot be reached. */
const PULSE_MAX_BACKOFF_MS = 15_000;

interface SubscriptionEntry {
  subscription: RealtimeSubscription;
  listeners: Set<Listener>;
}

function eventMatches(subscription: RealtimeSubscription, event: RealtimeChangeEvent): boolean {
  if (subscription.scope === 'TOURNAMENT') return event.tournamentId === subscription.id;
  if (subscription.scope === 'CATEGORY') return event.type !== 'tournament.changed' && event.categoryId === subscription.id;
  return event.type === 'match.changed' && event.matchId === subscription.id;
}

export class RealtimeClient {
  private readonly socket: RealtimeSocket;
  private readonly subscriptions = new Map<string, SubscriptionEntry>();
  private readonly reconnectListeners = new Set<() => void>();
  private readonly statusListeners = new Set<(status: Status) => void>();
  private connectedBefore = false;
  /** The latest viewer count per tournament; forgotten while disconnected (it would go stale). */
  private readonly viewerCounts = new Map<string, number>();
  private readonly viewerListeners = new Map<string, Set<(count: number | null) => void>>();
  private token: string | null = null;

  constructor(origin: string, path: string, socketFactory: typeof io = io) {
    this.socket = socketFactory(origin, { path, autoConnect: false, auth: {} });
    this.socket.on(REALTIME_CHANGE_EVENT, (candidate) => {
      const parsed = realtimeChangeEventSchema.safeParse(candidate);
      if (parsed.success) this.dispatch(parsed.data);
    });
    this.socket.on('connect', () => {
      for (const entry of this.subscriptions.values()) this.join(entry.subscription);
      this.emitStatus('connected');
      if (this.connectedBefore) for (const listener of this.reconnectListeners) listener();
      this.connectedBefore = true;
    });
    this.socket.on(REALTIME_VIEWERS_EVENT, (candidate) => {
      const parsed = realtimeViewersSchema.safeParse(candidate);
      if (!parsed.success) return;
      this.viewerCounts.set(parsed.data.tournamentId, parsed.data.count);
      for (const listener of this.viewerListeners.get(parsed.data.tournamentId) ?? []) listener(parsed.data.count);
    });
    this.socket.on('disconnect', () => {
      this.viewerCounts.clear();
      for (const listeners of this.viewerListeners.values()) for (const listener of listeners) listener(null);
      this.emitStatus('disconnected');
    });
    this.socket.on('connect_error', () => this.emitStatus('disconnected'));
  }

  private dispatch(event: RealtimeChangeEvent): void {
    for (const entry of this.subscriptions.values()) {
      if (eventMatches(entry.subscription, event)) {
        for (const listener of entry.listeners) listener(event);
      }
    }
  }

  private pulseStop: (() => void) | null = null;

  /**
   * Follows changes by asking every couple of seconds instead of holding a connection (a
   * host that limits concurrent requests counts every open connection against it). The
   * events reach the same listeners as socket events do. Paused while the tab is hidden;
   * on return it catches up on everything since, or asks the screens to reload if that is
   * more than the server remembers.
   */
  startPulse(fetchPulse: PulseFetcher, intervalMs = PULSE_INTERVAL_MS): void {
    this.stopPulse();
    let cursor: { boot: string; seq: number } | null = null;
    let running = true;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const tick = async (): Promise<void> => {
      let wait = intervalMs;
      const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
      if (!hidden) {
        try {
          const pulse = await fetchPulse(cursor);
          if (!running) return;
          cursor = { boot: pulse.boot, seq: pulse.seq };
          failures = 0;
          for (const event of pulse.events) this.dispatch(event);
          if (pulse.reset) for (const listener of this.reconnectListeners) listener();
          this.emitStatus('connected');
        } catch {
          if (!running) return;
          failures += 1;
          wait = Math.min(PULSE_MAX_BACKOFF_MS, intervalMs * 2 ** failures);
          this.emitStatus('disconnected');
        }
      }
      if (running) timer = setTimeout(() => void tick(), wait);
    };
    const returned = () => {
      if (typeof document === 'undefined' || document.visibilityState === 'hidden') return;
      clearTimeout(timer);
      void tick();
    };

    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', returned);
    this.pulseStop = () => {
      running = false;
      clearTimeout(timer);
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', returned);
    };
    void tick();
  }

  /** Lets go of the connection only (a screen that asks instead keeps asking). */
  releaseSocket(): void {
    this.socket.disconnect();
  }

  stopPulse(): void {
    this.pulseStop?.();
    this.pulseStop = null;
  }

  connect(accessToken: string | null): void {
    // Signing in or out changes who the socket is; a renewed token for the same session
    // does not, so it is only kept for the next handshake instead of dropping a live
    // connection every few minutes.
    const identityChanged = (accessToken === null) !== (this.token === null);
    this.token = accessToken;
    this.socket.auth = accessToken === null ? {} : { accessToken };
    if (identityChanged && this.socket.connected) this.socket.disconnect();
    if (!this.socket.connected) this.socket.connect();
  }

  subscribe(subscription: RealtimeSubscription, listener: Listener): () => void {
    const key = realtimeRoomName(subscription);
    const existing = this.subscriptions.get(key);
    if (existing === undefined) {
      this.subscriptions.set(key, { subscription, listeners: new Set([listener]) });
      if (this.socket.connected) this.join(subscription);
    } else {
      existing.listeners.add(listener);
    }
    return () => {
      const entry = this.subscriptions.get(key);
      if (entry === undefined) return;
      entry.listeners.delete(listener);
      if (entry.listeners.size === 0) {
        this.subscriptions.delete(key);
        if (this.socket.connected) this.socket.emit(REALTIME_UNSUBSCRIBE_EVENT, subscription);
      }
    };
  }

  /**
   * How many people have this tournament's public pages open, as the server pushes it to
   * a connection following the tournament (null: not known, e.g. while disconnected).
   */
  onViewers(tournamentId: string, listener: (count: number | null) => void): () => void {
    const listeners = this.viewerListeners.get(tournamentId) ?? new Set();
    listeners.add(listener);
    this.viewerListeners.set(tournamentId, listeners);
    listener(this.viewerCounts.get(tournamentId) ?? null);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) this.viewerListeners.delete(tournamentId);
    };
  }

  onReconnect(listener: () => void): () => void {
    this.reconnectListeners.add(listener);
    return () => { this.reconnectListeners.delete(listener); };
  }

  onStatus(listener: (status: Status) => void): () => void {
    this.statusListeners.add(listener);
    listener(this.socket.connected ? 'connected' : 'disconnected');
    return () => { this.statusListeners.delete(listener); };
  }

  disconnect(): void {
    this.stopPulse();
    this.socket.disconnect();
  }

  private join(subscription: RealtimeSubscription): void {
    this.socket.emit(REALTIME_SUBSCRIBE_EVENT, subscription, () => undefined);
  }

  private emitStatus(status: Status): void {
    for (const listener of this.statusListeners) listener(status);
  }
}

export type RealtimeConnectionStatus = Status;
