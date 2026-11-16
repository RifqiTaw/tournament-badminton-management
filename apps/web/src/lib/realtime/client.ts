import {
  REALTIME_CHANGE_EVENT,
  REALTIME_SUBSCRIBE_EVENT,
  REALTIME_UNSUBSCRIBE_EVENT,
  realtimeChangeEventSchema,
  realtimeRoomName,
  type RealtimeChangeEvent,
  type RealtimeSubscription,
  type RealtimeSubscriptionAck,
} from '@tournament/contracts';
import { io, type Socket } from 'socket.io-client';

interface ServerEvents {
  [REALTIME_CHANGE_EVENT]: (event: unknown) => void;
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
  private token: string | null = null;

  constructor(origin: string, path: string, socketFactory: typeof io = io) {
    this.socket = socketFactory(origin, { path, autoConnect: false, auth: {} });
    this.socket.on(REALTIME_CHANGE_EVENT, (candidate) => {
      const parsed = realtimeChangeEventSchema.safeParse(candidate);
      if (!parsed.success) return;
      for (const entry of this.subscriptions.values()) {
        if (eventMatches(entry.subscription, parsed.data)) {
          for (const listener of entry.listeners) listener(parsed.data);
        }
      }
    });
    this.socket.on('connect', () => {
      for (const entry of this.subscriptions.values()) this.join(entry.subscription);
      this.emitStatus('connected');
      if (this.connectedBefore) for (const listener of this.reconnectListeners) listener();
      this.connectedBefore = true;
    });
    this.socket.on('disconnect', () => this.emitStatus('disconnected'));
    this.socket.on('connect_error', () => this.emitStatus('disconnected'));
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
