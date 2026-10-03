'use client';

import type { LoginRequest, MyCommunity, RegisterRequest, ScorerAssignment, User } from '@tournament/contracts';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { ApiClient, ApiClientError } from '@/lib/api/client';
import { getApiBaseUrl } from '@/lib/api/config';
import { getCurrentUser, login as loginRequest, logout as logoutRequest, refresh, register as registerRequest } from '@/lib/api/auth';

export type SessionStatus = 'loading' | 'authenticated' | 'anonymous';
export type CommunitiesStatus = 'idle' | 'loading' | 'ready';

interface AuthContextValue {
  status: SessionStatus;
  user: User | null;
  accessToken: string | null;
  api: ApiClient;
  communities: MyCommunity[];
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

let refreshInFlight: Promise<Awaited<ReturnType<typeof refresh>>> | null = null;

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

export function AuthProvider({ children, initialSession }: { children: ReactNode; initialSession?: InitialSession | null }) {
  const [status, setStatus] = useState<SessionStatus>(initialSession?.user ? 'authenticated' : initialSession === null ? 'anonymous' : 'loading');
  const [user, setUser] = useState<User | null>(initialSession?.user ?? null);
  const accessTokenRef = useRef<string | null>(initialSession?.accessToken ?? null);
  const [accessToken, setAccessToken] = useState<string | null>(initialSession?.accessToken ?? null);
  const api = useMemo(() => new ApiClient({ baseUrl: getApiBaseUrl(), getAccessToken: () => accessTokenRef.current }), []);

  const [communities, setCommunities] = useState<MyCommunity[]>(initialSession?.communities ?? []);
  const [assignments, setAssignments] = useState<ScorerAssignment[]>(initialSession?.assignments ?? []);
  const [communitiesStatus, setCommunitiesStatus] = useState<CommunitiesStatus>(initialSession !== undefined ? 'ready' : 'idle');
  const [currentCommunityId, setCurrentCommunityIdState] = useState<string | null>(() => {
    const initial = initialSession?.communities;
    if (initial === undefined) return null;
    const stored = initialSession?.user ? readStoredCommunityId(initialSession.user.id) : null;
    return stored !== null && initial.some((community) => community.id === stored) ? stored : (initial[0]?.id ?? null);
  });

  const acceptSession = useCallback((session: { accessToken: string; user: User }) => {
    accessTokenRef.current = session.accessToken;
    setAccessToken(session.accessToken);
    setUser(session.user);
    setStatus('authenticated');
    setCommunitiesStatus('idle');
  }, []);

  useEffect(() => {
    if (initialSession !== undefined) return;
    let active = true;
    void restoreSession(api)
      .then((session) => { if (active) acceptSession(session); })
      .catch((error: unknown) => {
        if (!active) return;
        accessTokenRef.current = null;
        setAccessToken(null);
        setUser(null);
        setStatus('anonymous');
        if (error instanceof ApiClientError && error.status === 401) return;
      });
    return () => { active = false; };
  }, [acceptSession, api, initialSession]);

  const loadContext = useCallback(async (userId: string) => {
    setCommunitiesStatus('loading');
    try {
      const context = await getCurrentUser(api);
      setCommunities(context.communities);
      setAssignments(context.assignments);
      const stored = readStoredCommunityId(userId);
      const resolved = stored !== null && context.communities.some((community) => community.id === stored) ? stored : (context.communities[0]?.id ?? null);
      setCurrentCommunityIdState(resolved);
    } catch {
      setCommunities([]);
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
    accessTokenRef.current = null;
    setAccessToken(null);
    setUser(null);
    setStatus('anonymous');
    setCommunities([]);
    setAssignments([]);
    setCommunitiesStatus('idle');
    setCurrentCommunityIdState(null);
  }, [api]);

  const currentCommunity = useMemo(() => communities.find((community) => community.id === currentCommunityId) ?? null, [communities, currentCommunityId]);

  const value = useMemo<AuthContextValue>(() => ({
    status,
    user,
    accessToken,
    api,
    communities,
    assignments,
    communitiesStatus,
    currentCommunityId,
    currentCommunity,
    setCurrentCommunityId,
    refreshCommunities,
    login,
    register,
    logout,
  }), [accessToken, api, assignments, communities, communitiesStatus, currentCommunity, currentCommunityId, login, logout, refreshCommunities, register, setCurrentCommunityId, status, user]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (context === null) throw new Error('useAuth must be used inside AuthProvider');
  return context;
}
