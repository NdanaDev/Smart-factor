import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ApiError, rawRequest, type RequestOptions } from './api';
import type { AdminRole, Session, SessionUser } from './types';

// Session handling for the admin dashboards.
//
// The access token (15 minutes) lives only in memory. The refresh token is kept in
// sessionStorage, so a reload keeps you signed in but closing the tab signs you out.
// Every refresh rotates it (the API detects a replayed refresh token).
// Only the two admin roles may use this app; suppliers and buyers use the mobile app.

const REFRESH_KEY = 'smart_factor.admin.refresh_token';
const ADMIN_ROLES: readonly AdminRole[] = ['zamtel_admin', 'zra_admin'];

export const isAdminRole = (role: string): role is AdminRole => (ADMIN_ROLES as readonly string[]).includes(role);

export const roleLabel = (role: string): string =>
  ({ zamtel_admin: 'Zamtel-Admin', zra_admin: 'ZRA-Admin', supplier: 'Supplier', buyer: 'Buyer' })[role] ?? role;

export type AuthStatus = 'restoring' | 'signed_out' | 'signed_in';

export interface PinSetupStart {
  expires_in: number;
  dev_code?: string;
}

interface AuthValue {
  status: AuthStatus;
  user: (SessionUser & { role: AdminRole }) | null;
  /** Shown on the sign-in screen after a sign-out or an expired session. */
  notice: string | null;
  login(identifier: string, pin: string): Promise<void>;
  /** First sign-in of a seeded admin: send an email code. */
  startPinSetup(email: string): Promise<PinSetupStart>;
  /** Check the email code; returns the sign-up token for choosing a PIN. */
  verifyPinSetup(email: string, code: string): Promise<string>;
  /** Choose the PIN; signs the admin in. */
  finishPinSetup(signupToken: string, pin: string): Promise<void>;
  logout(notice?: string): Promise<void>;
  /** An authenticated request; refreshes the access token when needed. */
  request<T>(path: string, opts?: Omit<RequestOptions, 'token'>): Promise<T>;
}

const AuthContext = createContext<AuthValue | null>(null);

const storage = {
  get: (): string | null => {
    try {
      return sessionStorage.getItem(REFRESH_KEY);
    } catch {
      return null;
    }
  },
  set: (token: string | null) => {
    try {
      if (token) sessionStorage.setItem(REFRESH_KEY, token);
      else sessionStorage.removeItem(REFRESH_KEY);
    } catch {
      // Storage unavailable (private mode): the session lasts until reload.
    }
  },
};

const notAdmin = () =>
  new ApiError(403, 'NOT_ADMIN', 'This dashboard is for the Zamtel-Admin and the ZRA-Admin. Suppliers and buyers use the Smart-Factor app.');

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>('restoring');
  const [user, setUser] = useState<AuthValue['user']>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const access = useRef<{ token: string; expiresAt: number } | null>(null);
  const refreshToken = useRef<string | null>(storage.get());
  const refreshing = useRef<Promise<void> | null>(null);

  const clear = useCallback((message: string | null) => {
    access.current = null;
    refreshToken.current = null;
    storage.set(null);
    setUser(null);
    setNotice(message);
    setStatus('signed_out');
  }, []);

  const adopt = useCallback(
    async (session: Session) => {
      if (!isAdminRole(session.user.role)) {
        // Don't keep a supplier or buyer session here; end it on the server too.
        rawRequest('/auth/logout', { method: 'POST', body: { refresh_token: session.refresh_token } }).catch(() => {});
        clear(null);
        throw notAdmin();
      }
      access.current = { token: session.access_token, expiresAt: Date.now() + session.expires_in * 1000 };
      refreshToken.current = session.refresh_token;
      storage.set(session.refresh_token);
      setUser({ ...session.user, role: session.user.role });
      setNotice(null);
      setStatus('signed_in');
    },
    [clear],
  );

  /** One refresh at a time; concurrent callers share it. */
  const refresh = useCallback((): Promise<void> => {
    if (refreshing.current) return refreshing.current;
    const token = refreshToken.current;
    if (!token) return Promise.reject(new ApiError(401, 'UNAUTHENTICATED', 'Sign in again'));
    refreshing.current = rawRequest<Session>('/auth/refresh', { method: 'POST', body: { refresh_token: token } })
      .then(adopt)
      .catch((e: unknown) => {
        if (e instanceof ApiError && e.code !== 'NETWORK_ERROR') clear('Your session ended. Sign in again.');
        throw e;
      })
      .finally(() => {
        refreshing.current = null;
      });
    return refreshing.current;
  }, [adopt, clear]);

  // Restore the session after a reload.
  useEffect(() => {
    if (!refreshToken.current) {
      setStatus('signed_out');
      return;
    }
    refresh().catch((e: unknown) => {
      if (e instanceof ApiError && e.code === 'NETWORK_ERROR') {
        setNotice(e.message);
        setStatus('signed_out');
      }
    });
  }, [refresh]);

  const request = useCallback(
    async <T,>(path: string, opts: Omit<RequestOptions, 'token'> = {}): Promise<T> => {
      if (!access.current || access.current.expiresAt - Date.now() < 30_000) await refresh();
      try {
        return await rawRequest<T>(path, { ...opts, token: access.current?.token });
      } catch (e) {
        if (e instanceof ApiError && e.status === 401 && e.code === 'UNAUTHENTICATED') {
          await refresh();
          return rawRequest<T>(path, { ...opts, token: access.current?.token });
        }
        if (e instanceof ApiError && e.code === 'ACCOUNT_SUSPENDED') clear(e.message);
        throw e;
      }
    },
    [refresh, clear],
  );

  const value = useMemo<AuthValue>(
    () => ({
      status,
      user,
      notice,
      request,
      async login(identifier, pin) {
        const session = await rawRequest<Session>('/auth/login', { method: 'POST', body: { identifier: identifier.trim(), pin } });
        await adopt(session);
      },
      async startPinSetup(email) {
        // admin: true: only an existing admin account gets a code; any other email is refused
        // (404 ADMIN_NOT_FOUND) instead of quietly starting a supplier sign-up.
        return rawRequest<PinSetupStart>('/auth/email-code', { method: 'POST', body: { email: email.trim(), admin: true } });
      },
      async verifyPinSetup(email, code) {
        const res = await rawRequest<{ signup_token: string; role: string; next_step: string }>('/auth/verify-email', {
          method: 'POST',
          body: { email: email.trim(), code },
        });
        if (!isAdminRole(res.role)) throw notAdmin();
        return res.signup_token;
      },
      async finishPinSetup(signupToken, pin) {
        const session = await rawRequest<Session>('/auth/pin', { method: 'POST', body: { pin }, token: signupToken });
        await adopt(session);
      },
      async logout(message = "You're signed out.") {
        const token = refreshToken.current;
        clear(message);
        if (token) await rawRequest('/auth/logout', { method: 'POST', body: { refresh_token: token } }).catch(() => {});
      },
    }),
    [status, user, notice, request, adopt, clear],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
}
