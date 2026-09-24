'use client';

import type { LoginRequest, User, UserRole } from '@tournament/contracts';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { ApiClient, ApiClientError } from '@/lib/api/client';
import { getApiBaseUrl } from '@/lib/api/config';
import { login as loginRequest, logout as logoutRequest, refresh } from '@/lib/api/auth';

export type SessionStatus = 'loading' | 'authenticated' | 'anonymous';

interface AuthContextValue {
  status: SessionStatus;
  user: User | null;
  role: UserRole | 'PUBLIC';
  accessToken: string | null;
  api: ApiClient;
  login: (input: LoginRequest) => Promise<User>;
  logout: () => Promise<void>;
}

interface InitialSession {
  user: User;
  accessToken: string;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children, initialSession }: { children: ReactNode; initialSession?: InitialSession | null }) {
  const [status, setStatus] = useState<SessionStatus>(initialSession?.user ? 'authenticated' : initialSession === null ? 'anonymous' : 'loading');
  const [user, setUser] = useState<User | null>(initialSession?.user ?? null);
  const accessTokenRef = useRef<string | null>(initialSession?.accessToken ?? null);
  const [accessToken, setAccessToken] = useState<string | null>(initialSession?.accessToken ?? null);
  const api = useMemo(() => new ApiClient({ baseUrl: getApiBaseUrl(), getAccessToken: () => accessTokenRef.current }), []);

  const acceptSession = useCallback((session: { accessToken: string; user: User }) => {
    accessTokenRef.current = session.accessToken;
    setAccessToken(session.accessToken);
    setUser(session.user);
    setStatus('authenticated');
  }, []);

  useEffect(() => {
    if (initialSession !== undefined) return;
    let active = true;
    void refresh(api)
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

  const login = useCallback(async (input: LoginRequest) => {
    const session = await loginRequest(api, input);
    acceptSession(session);
    return session.user;
  }, [acceptSession, api]);

  const logout = useCallback(async () => {
    await logoutRequest(api).catch(() => undefined);
    accessTokenRef.current = null;
    setAccessToken(null);
    setUser(null);
    setStatus('anonymous');
  }, [api]);

  const value = useMemo<AuthContextValue>(() => ({
    status,
    user,
    role: user?.role ?? 'PUBLIC',
    accessToken,
    api,
    login,
    logout,
  }), [accessToken, api, login, logout, status, user]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (context === null) throw new Error('useAuth must be used inside AuthProvider');
  return context;
}
