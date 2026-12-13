'use client';

import type { LoginRequest, MyCommunity, RegisterRequest, ScorerAssignment, User } from '@tournament/contracts';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { ApiClient, ApiClientError, ApiContractError, ApiNetworkError } from '@/lib/api/client';
import { getApiBaseUrl } from '@/lib/api/config';
import { getCurrentUser, login as loginRequest, logout as logoutRequest, refresh, register as registerRequest } from '@/lib/api/auth';

export type SessionStatus = 'loading' | 'authenticated' | 'anonymous';
export type CommunitiesStatus = 'idle' | 'loading' | 'ready';

interface AuthContextValue {
  status: SessionStatus;
  /** Still 'loading' because the server gives no answer; it is asked again until it does. */
  waitingForServer: boolean;
  /** The server ended the session while the page was open; signing in again is the only way on. */
  sessionExpired: boolean;
  user: User | null;
  accessToken: string | null;
  api: ApiClient;
  communities: MyCommunity[];
  canCreateCommunity: boolean;
  assignments: ScorerAssignment[];
  communitiesStatus: CommunitiesStatus;
  currentCommunityId: string | null;
  currentCommunity: MyCommunity | null;
  setCurrentCommunityId: (communityId: string | null) => void;
  refreshCommunities: () => Promise<void>;
  login: (input: LoginRequest) => Promise<User>;
  register: (input: RegisterRequest) => Promise<User>;
  logout: () => Promise<void>;
}

interface InitialSession {
  user: User;
  accessToken: string;
  /** When omitted, defaults to empty — callers that supply `initialSession` own the community context (no auto-fetch). */
  communities?: MyCommunity[];
  assignments?: ScorerAssignment[];
}

const AuthContext = createContext<AuthContextValue | null>(null);

/** How long before an access token expires it is renewed. */
const RENEW_BEFORE_EXPIRY_MS = 60_000;
/** How soon a renewal that got no answer is tried again. */
const RENEW_RETRY_MS = 5_000;

let refreshInFlight:Promise<Awaited<ReturnType<typeof refresh>>> | null = null;

/**
 * Refresh tokens are single-use: the server rotates them, so two refreshes sent with
 * the same cookie make the later one fail with 401 and look like a logout. That race
 * happened on every reload in development (StrictMode runs the restore effect twice)
 * and across tabs. Calls in one tab share a single request, and tabs take turns via a
 * Web Lock so each one sends the cookie the previous refresh just rotated.
 */
function restoreSession(api: ApiClient): Promise<Awaited<ReturnType<typeof refresh>>> {
  if (refreshInFlight !== null) return refreshInFlight;
  const request = () => refresh(api);
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  const pending: Promise<Awaited<ReturnType<typeof refresh>>> = locks === undefined
    ? request()
    // lib.dom types an async lock callback as a nested promise; `then` flattens it.
    : locks.request('courtcontrol-auth-refresh', request).then((result) => result);
  const shared = pending.finally(() => { refreshInFlight = null; });
  refreshInFlight = shared;
  return shared;
}

function storageKey(userId: string): string {
  return `courtcontrol.currentCommunityId.${userId}`;
}

function readStoredCommunityId(userId: string): string | null {
  try {
    return window.localStorage.getItem(storageKey(userId));
  } catch {
    return null;
  }
}

function writeStoredCommunityId(userId: string, communityId: string | null): void {
  try {
    if (communityId) window.localStorage.setItem(storageKey(userId), communityId);
    else window.localStorage.removeItem(storageKey(userId));
  } catch {
    // Best-effort only — a blocked or private-mode store must not break the app.
  }
}

/**
 * The last signed-in user, kept so the court-phone screens open while the network is
 * down (an offline reload cannot reach the refresh endpoint). It only shows who was
 * signed in: every request still needs a real token, which is restored once online.
 */
const OFFLINE_USER_KEY = 'courtcontrol.offlineUser.v1';
/** Pages that may open on a remembered session while offline. */
const OFFLINE_PATHS = ['/scorer'];
/** How often a remembered session retries the server while offline. */
const OFFLINE_RETRY_MS = 15_000;

/** Pages that wait for a server that gives no answer, instead of asking to sign in. */
const WAITING_PATHS = ['/scorer', '/monitor'];

const isUnder = (prefixes: readonly string[]) =>
  prefixes.some((prefix) => window.location.pathname === prefix || window.location.pathname.startsWith(`${prefix}/`));

/**
 * Whether the server never really answered: no connection, a restart or a fault on its
 * side, or something else speaking for it (a WiFi sign-in page, not our JSON). None of
 * these says anything about the session.
 */
function gaveNoAnswer(error: unknown): boolean {
  if (error instanceof ApiNetworkError || error instanceof ApiContractError) return true;
  return error instanceof ApiClientError && (error.status === 429 || error.status >= 500);
}

function rememberUser(user: User | null): void {
  try {
    if (user === null) window.localStorage.removeItem(OFFLINE_USER_KEY);
    else window.localStorage.setItem(OFFLINE_USER_KEY, JSON.stringify(user));
  } catch {
    // Best-effort only.
  }
}

function rememberedUser(): User | null {
  try {
    const raw = isUnder(OFFLINE_PATHS) ? window.localStorage.getItem(OFFLINE_USER_KEY) : null;
    return raw === null ? null : JSON.parse(raw) as User;
  } catch {
    return null;
  }
}

export function AuthProvider({ children, initialSession }: { children: ReactNode; initialSession?: InitialSession | null }) {
  const [status, setStatus] = useState<SessionStatus>(initialSession?.user ? 'authenticated' : initialSession === null ? 'anonymous' : 'loading');
  const [user, setUser] = useState<User | null>(initialSession?.user ?? null);
  const accessTokenRef = useRef<string | null>(initialSession?.accessToken ?? null);
  const [accessToken, setAccessToken] = useState<string | null>(initialSession?.accessToken ?? null);
  // Set below, once `api` exists; the client calls it when an access token has expired.
  const renewRef = useRef<() => Promise<string | null>>(async () => null);
  const api = useMemo(() => new ApiClient({
    baseUrl: getApiBaseUrl(),
    getAccessToken: () => accessTokenRef.current,
    onUnauthorized: () => renewRef.current(),
  }), []);
  /** When the current access token stops working, from the server's `expiresIn`. */
  const [expiresAt, setExpiresAt] = useState<number | null>(null);

  /**
   * Swaps in a fresh access token from the refresh cookie without disturbing the page:
   * a form being filled keeps its input. Returns null when the session is really over.
   */
  // True while signed in only on a remembered user (offline): no token yet.
  const offlineRef = useRef(false);
  const [offline, setOffline] = useState(false);
  const [waitingForServer, setWaitingForServer] = useState(false);
  const [sessionExpired, setSessionExpired] = useState(false);
  const sessionExpiredRef = useRef(false);
  const markSessionExpired = useCallback((expired: boolean) => {
    sessionExpiredRef.current = expired;
    setSessionExpired(expired);
  }, []);
  renewRef.current = async () => {
    if (accessTokenRef.current === null && !offlineRef.current) return null;
    try {
      const session = await restoreSession(api);
      accessTokenRef.current = session.accessToken;
      setAccessToken(session.accessToken);
      setUser(session.user);
      setExpiresAt(Date.now() + session.expiresIn * 1000);
      rememberUser(session.user);
      markSessionExpired(false);
      if (offlineRef.current) {
        offlineRef.current = false;
        setOffline(false);
        setCommunitiesStatus('idle');
      }
      return session.accessToken;
    } catch (error) {
      if (!offlineRef.current && error instanceof ApiClientError && error.status === 401) markSessionExpired(true);
      // The session really ended while offline: stop pretending it is there.
      if (offlineRef.current && error instanceof ApiClientError && error.status === 401) {
        offlineRef.current = false;
        setOffline(false);
        rememberUser(null);
        setUser(null);
        setStatus('anonymous');
      }
      return null;
    }
  };

  // While on a remembered session, keep trying to get a real one back.
  useEffect(() => {
    if (!offline) return;
    const retry = () => void renewRef.current();
    const timer = setInterval(retry, OFFLINE_RETRY_MS);
    window.addEventListener('online', retry);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', retry);
    };
  }, [offline]);

  // Renew a minute before expiry, so live connections and the next save never meet an
  // expired token; also on return to a tab that slept past it.
  useEffect(() => {
    if (expiresAt === null || accessToken === null) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let active = true;
    // A renewal with no answer is retried at once: the server may already have replaced
    // the cookie's token, so waiting until the access token runs out is too late.
    const renewIfDue = () => {
      if (Date.now() < expiresAt - RENEW_BEFORE_EXPIRY_MS || sessionExpiredRef.current) return;
      void renewRef.current().then((token) => {
        if (token !== null || !active || sessionExpiredRef.current) return;
        clearTimeout(timer);
        timer = setTimeout(renewIfDue, RENEW_RETRY_MS);
      });
    };
    timer = setTimeout(renewIfDue, Math.max(0, expiresAt - RENEW_BEFORE_EXPIRY_MS - Date.now()));
    const onVisible = () => { if (document.visibilityState === 'visible') renewIfDue(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      active = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [accessToken, expiresAt]);

  const [communities, setCommunities] = useState<MyCommunity[]>(initialSession?.communities ?? []);
  // Only hides the button; the server is what refuses.
  const [canCreateCommunity, setCanCreateCommunity] = useState(initialSession !== undefined);
  const [assignments, setAssignments] = useState<ScorerAssignment[]>(initialSession?.assignments ?? []);
  const [communitiesStatus, setCommunitiesStatus] = useState<CommunitiesStatus>(initialSession !== undefined ? 'ready' : 'idle');
  const [currentCommunityId, setCurrentCommunityIdState] = useState<string | null>(() => {
    const initial = initialSession?.communities;
    if (initial === undefined) return null;
    const stored = initialSession?.user ? readStoredCommunityId(initialSession.user.id) : null;
    return stored !== null && initial.some((community) => community.id === stored) ? stored : (initial[0]?.id ?? null);
  });

  const acceptSession = useCallback((session: { accessToken: string; user: User; expiresIn?: number }) => {
    accessTokenRef.current = session.accessToken;
    setAccessToken(session.accessToken);
    setExpiresAt(session.expiresIn === undefined ? null : Date.now() + session.expiresIn * 1000);
    setUser(session.user);
    setStatus('authenticated');
    setCommunitiesStatus('idle');
    rememberUser(session.user);
    markSessionExpired(false);
  }, [markSessionExpired]);

  useEffect(() => {
    if (initialSession !== undefined) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const restore = () => void restoreSession(api)
      .then((session) => {
        if (!active) return;
        setWaitingForServer(false);
        acceptSession(session);
      })
      .catch((error: unknown) => {
        if (!active) return;
        accessTokenRef.current = null;
        setAccessToken(null);
        // No answer from the server (offline, restarting): a court phone carries on as the
        // user it last knew, and the real session follows once the server answers.
        const noAnswer = gaveNoAnswer(error);
        const remembered = noAnswer ? rememberedUser() : null;
        if (remembered !== null) {
          offlineRef.current = true;
          setOffline(true);
          setUser(remembered);
          setCommunitiesStatus('ready');
          setStatus('authenticated');
          return;
        }
        // A courtside screen has nobody at it to press anything: it keeps asking by itself.
        if (noAnswer && isUnder(WAITING_PATHS)) {
          setWaitingForServer(true);
          clearTimeout(timer);
          timer = setTimeout(restore, RENEW_RETRY_MS);
          return;
        }
        setWaitingForServer(false);
        setUser(null);
        setStatus('anonymous');
        if (error instanceof ApiClientError && error.status === 401) rememberUser(null);
      });
    restore();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [acceptSession, api, initialSession]);

  const loadContext = useCallback(async (userId: string) => {
    setCommunitiesStatus('loading');
    try {
      const context = await getCurrentUser(api);
      setCommunities(context.communities);
      setCanCreateCommunity(context.canCreateCommunity !== false);
      setAssignments(context.assignments);
      const stored = readStoredCommunityId(userId);
      const resolved = stored !== null && context.communities.some((community) => community.id === stored) ? stored : (context.communities[0]?.id ?? null);
      setCurrentCommunityIdState(resolved);
    } catch {
      setCommunities([]);
      setCanCreateCommunity(false);
      setAssignments([]);
      setCurrentCommunityIdState(null);
    } finally {
      setCommunitiesStatus('ready');
    }
  }, [api]);

  useEffect(() => {
    if (status !== 'authenticated' || user === null || communitiesStatus !== 'idle') return;
    void loadContext(user.id);
  }, [communitiesStatus, loadContext, status, user]);

  const refreshCommunities = useCallback(async () => {
    if (user === null) return;
    await loadContext(user.id);
  }, [loadContext, user]);

  const setCurrentCommunityId = useCallback((communityId: string | null) => {
    setCurrentCommunityIdState(communityId);
    if (user) writeStoredCommunityId(user.id, communityId);
  }, [user]);

  const login = useCallback(async (input: LoginRequest) => {
    const session = await loginRequest(api, input);
    acceptSession(session);
    return session.user;
  }, [acceptSession, api]);

  const register = useCallback(async (input: RegisterRequest) => {
    const session = await registerRequest(api, input);
    acceptSession(session);
    return session.user;
  }, [acceptSession, api]);

  const logout = useCallback(async () => {
    await logoutRequest(api).catch(() => undefined);
    rememberUser(null);
    markSessionExpired(false);
    offlineRef.current = false;
    setOffline(false);
    accessTokenRef.current = null;
    setAccessToken(null);
    setUser(null);
    setStatus('anonymous');
    setCommunities([]);
    setAssignments([]);
    setCommunitiesStatus('idle');
    setCurrentCommunityIdState(null);
  }, [api, markSessionExpired]);

  const currentCommunity = useMemo(() => communities.find((community) => community.id === currentCommunityId) ?? null, [communities, currentCommunityId]);

  const value = useMemo<AuthContextValue>(() => ({
    status,
    waitingForServer,
    sessionExpired,
    user,
    accessToken,
    api,
    communities,
    canCreateCommunity,
    assignments,
    communitiesStatus,
    currentCommunityId,
    currentCommunity,
    setCurrentCommunityId,
    refreshCommunities,
    login,
    register,
    logout,
  }), [accessToken, api, assignments, canCreateCommunity, communities, communitiesStatus, currentCommunity, currentCommunityId, login, logout, refreshCommunities, register, sessionExpired, setCurrentCommunityId, status, user, waitingForServer]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (context === null) throw new Error('useAuth must be used inside AuthProvider');
  return context;
}
