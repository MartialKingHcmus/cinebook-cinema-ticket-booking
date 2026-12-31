import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { registerAuthRecoveryHandler } from '../../lib/api-client.js';
import { useAuth } from '../../app/auth-context.js';
import { authApi } from './auth.api.js';
import { AuthRuntimeContext } from './auth-runtime-context.jsx';

const AUTH_LOCK_NAME = 'cinebook-auth-session-mutation-v1';
const AUTH_CHANNEL_NAME = 'cinebook-auth-session-v1';

function anonymousState(status = 'anonymous', error = null) {
  return { status, user: null, expiresAt: null, busy: false, error };
}

function coordinationError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

async function withAuthLock(callback, channel) {
  if (!channel || typeof channel.postMessage !== 'function') {
    throw coordinationError(
      'AUTH_BROADCAST_CHANNEL_UNAVAILABLE',
      'Trình duyệt chưa khởi tạo được kênh đồng bộ phiên an toàn.',
    );
  }
  const locks = globalThis.navigator?.locks;
  if (!locks || typeof locks.request !== 'function') {
    throw coordinationError(
      'AUTH_CROSS_TAB_LOCK_UNAVAILABLE',
      'Trình duyệt chưa hỗ trợ khóa phiên an toàn giữa các thẻ.',
    );
  }
  return locks.request(AUTH_LOCK_NAME, { mode: 'exclusive' }, callback);
}

async function assertTokenResponse(response) {
  const { authResponseSchema } = await import('./auth.schemas.js');
  if (!authResponseSchema.safeParse(response).success) {
    throw new TypeError('Auth endpoint returned an invalid token response.');
  }
}

export function AuthRuntimeProvider({ children, initialize = true }) {
  const session = useAuth();
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const tokenRef = useRef(session.accessToken);
  tokenRef.current = session.accessToken;
  const sessionTokensRef = useRef(new Set(session.accessToken ? [session.accessToken] : []));
  const generationRef = useRef(0);
  const refreshPromiseRef = useRef(null);
  const channelRef = useRef(null);
  const coordinationErrorRef = useRef(null);
  const [state, setState] = useState(() =>
    anonymousState(initialize ? 'initializing' : 'anonymous'),
  );
  const stateRef = useRef(state);
  stateRef.current = state;

  const markCoordinationUnavailable = useCallback((error) => {
    const failure =
      typeof error?.code === 'string' && error.code.startsWith('AUTH_')
        ? error
        : coordinationError(
            'AUTH_BROADCAST_CHANNEL_UNAVAILABLE',
            'Không thể đồng bộ an toàn trạng thái đăng nhập giữa các thẻ.',
          );
    const hadAccessToken = Boolean(tokenRef.current);
    coordinationErrorRef.current = failure;
    ++generationRef.current;
    sessionTokensRef.current.clear();
    tokenRef.current = null;
    sessionRef.current.endSession();
    setState(anonymousState('coordination-unavailable', failure));
    // Logout only revokes the cookie-backed server session; it never refreshes or replays it.
    if (hadAccessToken) void authApi.logout().catch(() => {});
  }, []);

  const publish = useCallback(
    (type) => {
      const channel = channelRef.current;
      if (!channel) {
        markCoordinationUnavailable(
          coordinationError(
            'AUTH_BROADCAST_CHANNEL_UNAVAILABLE',
            'Kênh đồng bộ phiên chưa sẵn sàng.',
          ),
        );
        return false;
      }
      try {
        channel.postMessage({ type, timestamp: Date.now() });
        return true;
      } catch (error) {
        markCoordinationUnavailable(error);
        return false;
      }
    },
    [markCoordinationUnavailable],
  );

  const acceptTokenResponse = useCallback((response, { newSession = false } = {}) => {
    if (newSession) sessionRef.current.startSession(response.accessToken);
    else if (tokenRef.current) sessionRef.current.refreshAccessToken(response.accessToken);
    else sessionRef.current.startSession(response.accessToken);
    if (newSession || !tokenRef.current) sessionTokensRef.current.clear();
    sessionTokensRef.current.add(response.accessToken);
    while (sessionTokensRef.current.size > 4) {
      sessionTokensRef.current.delete(sessionTokensRef.current.values().next().value);
    }
    tokenRef.current = response.accessToken;
    const expiresAt = Date.now() + response.expiresIn * 1000;
    setState({ status: 'authenticated', user: response.user, expiresAt, busy: false, error: null });
    return response.accessToken;
  }, []);

  const refreshSession = useCallback(
    ({ expectedAccessToken, force = false, replaceSession = false, restore = false } = {}) => {
      if (refreshPromiseRef.current) return refreshPromiseRef.current;
      if (!force && expectedAccessToken && tokenRef.current !== expectedAccessToken) {
        return Promise.resolve(tokenRef.current);
      }

      const generation = generationRef.current;
      const refreshPromise = withAuthLock(async () => {
        if (generation !== generationRef.current) return null;
        if (!force && expectedAccessToken && tokenRef.current !== expectedAccessToken) {
          return tokenRef.current;
        }
        const response = restore ? await authApi.restoreSession() : await authApi.refresh();
        if (restore && response === null) return null;
        await assertTokenResponse(response);
        if (generation !== generationRef.current) return null;
        return acceptTokenResponse(response, { newSession: replaceSession || !tokenRef.current });
      }, channelRef.current).catch((error) => {
        // Obsolete-session failures must not expire a later session.
        if (generation !== generationRef.current) return null;
        throw error;
      });
      refreshPromiseRef.current = refreshPromise;
      void refreshPromise
        .finally(() => {
          if (refreshPromiseRef.current === refreshPromise) refreshPromiseRef.current = null;
        })
        .catch(() => {});
      return refreshPromise;
    },
    [acceptTokenResponse],
  );

  const login = useCallback(
    async (body) => {
      const generation = ++generationRef.current;
      setState((previous) => ({ ...previous, busy: true, error: null }));
      try {
        const response = await withAuthLock(() => authApi.login(body), channelRef.current);
        await assertTokenResponse(response);
        if (generation !== generationRef.current) return null;
        acceptTokenResponse(response, { newSession: true });
        if (!publish('session-replaced')) throw coordinationErrorRef.current;
        return response.user;
      } catch (error) {
        if (generation === generationRef.current) {
          setState((previous) => ({ ...previous, busy: false, error }));
        }
        throw error;
      }
    },
    [acceptTokenResponse, publish],
  );

  const logout = useCallback(async () => {
    const logoutGeneration = ++generationRef.current;
    sessionTokensRef.current.clear();
    tokenRef.current = null;
    sessionRef.current.endSession();
    setState(anonymousState('anonymous'));
    publish('logout');
    try {
      const outcome = await withAuthLock(async () => {
        // Prevent a delayed tab logout from revoking a newer session established before lock acquisition.
        if (logoutGeneration !== generationRef.current) {
          return { localOnly: true, superseded: true };
        }
        await authApi.logout();
        return { localOnly: false };
      }, channelRef.current);
      return outcome;
    } catch (error) {
      if (typeof error?.code === 'string' && error.code.startsWith('AUTH_')) {
        if (logoutGeneration !== generationRef.current) {
          return { localOnly: true, superseded: true };
        }
        try {
          await authApi.logout();
          return { localOnly: false, coordinationUnavailable: true };
        } catch (logoutError) {
          setState(anonymousState('coordination-unavailable', logoutError));
          return { localOnly: true, error: logoutError };
        }
      }
      setState(anonymousState('anonymous', error));
      return { localOnly: true, error };
    }
  }, [publish]);

  const replaceUser = useCallback((user) => {
    if (stateRef.current.status !== 'authenticated') return;
    setState((previous) => ({ ...previous, user }));
  }, []);

  const completeGoogleLogin = useCallback(
    async ({ confirmationId }) => {
      const generation = ++generationRef.current;
      setState((previous) => ({ ...previous, busy: true, error: null }));
      try {
        const response = await withAuthLock(async () => {
          const { googleOidcApi } = await import('./google-oidc.api.js');
          return googleOidcApi.completeLogin(confirmationId);
        }, channelRef.current);
        await assertTokenResponse(response);
        if (generation !== generationRef.current) return null;
        acceptTokenResponse(response, { newSession: true });
        if (!publish('session-replaced')) throw coordinationErrorRef.current;
        return response.user;
      } catch (error) {
        if (generation === generationRef.current) {
          setState((previous) => ({ ...previous, busy: false, error }));
        }
        throw error;
      }
    },
    [acceptTokenResponse, publish],
  );

  const completeGoogleLink = useCallback(
    async ({ confirmationId }) => {
      const generation = generationRef.current;
      setState((previous) => ({ ...previous, busy: true, error: null }));
      try {
        const result = await withAuthLock(async () => {
          const { googleOidcApi } = await import('./google-oidc.api.js');
          return googleOidcApi.completeLink(confirmationId, tokenRef.current);
        }, channelRef.current);
        if (generation !== generationRef.current) return null;
        ++generationRef.current;
        sessionTokensRef.current.clear();
        tokenRef.current = null;
        sessionRef.current.endSession();
        setState(anonymousState('anonymous'));
        publish('logout');
        return result;
      } catch (error) {
        if (generation === generationRef.current) {
          setState((previous) => ({ ...previous, busy: false, error }));
        }
        throw error;
      }
    },
    [publish],
  );

  const reconcileLostGoogleComplete = useCallback(async () => {
    try {
      const token = await refreshSession({ force: true, replaceSession: true });
      return { reconciled: Boolean(token) };
    } catch {
      return { reconciled: false };
    }
  }, [refreshSession]);

  const expireSession = useCallback(
    (error) => {
      if (typeof error?.code === 'string' && error.code.startsWith('AUTH_')) {
        markCoordinationUnavailable(error);
      } else {
        ++generationRef.current;
        sessionTokensRef.current.clear();
        tokenRef.current = null;
        sessionRef.current.endSession();
        setState(anonymousState('expired', error));
      }
      publish('logout');
    },
    [markCoordinationUnavailable, publish],
  );

  useEffect(
    () =>
      registerAuthRecoveryHandler(
        async ({ accessToken }) => {
          if (tokenRef.current !== accessToken) return tokenRef.current;
          try {
            return await refreshSession({ expectedAccessToken: accessToken });
          } catch (error) {
            expireSession(error);
            return null;
          }
        },
        {
          getSessionSnapshot: () => ({
            sessionScope: sessionRef.current.sessionScope,
            generation: generationRef.current,
          }),
          isSessionCurrent: (snapshot, accessToken) =>
            Boolean(
              snapshot &&
              snapshot.sessionScope &&
              snapshot.sessionScope === sessionRef.current.sessionScope &&
              snapshot.generation === generationRef.current &&
              sessionTokensRef.current.has(accessToken),
            ),
        },
      ),
    [expireSession, refreshSession],
  );

  useEffect(() => {
    let channel;
    try {
      if (typeof globalThis.BroadcastChannel !== 'function') {
        throw coordinationError(
          'AUTH_BROADCAST_CHANNEL_UNAVAILABLE',
          'Trình duyệt chưa hỗ trợ đồng bộ phiên an toàn giữa các thẻ.',
        );
      }
      channel = new globalThis.BroadcastChannel(AUTH_CHANNEL_NAME);
      if (!channel || typeof channel.postMessage !== 'function') {
        throw coordinationError(
          'AUTH_BROADCAST_CHANNEL_UNAVAILABLE',
          'Trình duyệt chưa khởi tạo được kênh đồng bộ phiên an toàn.',
        );
      }
      channelRef.current = channel;
      coordinationErrorRef.current = null;
      channel.onmessage = (event) => {
        if (event.data?.type === 'logout') {
          ++generationRef.current;
          sessionTokensRef.current.clear();
          tokenRef.current = null;
          sessionRef.current.endSession();
          setState(anonymousState('anonymous'));
        } else if (event.data?.type === 'session-replaced') {
          const replacementGeneration = ++generationRef.current;
          sessionTokensRef.current.clear();
          tokenRef.current = null;
          sessionRef.current.endSession();
          setState(anonymousState('initializing'));
          const previousRefresh = refreshPromiseRef.current;
          void Promise.resolve(previousRefresh)
            .catch(() => {})
            .then(() => {
              if (replacementGeneration !== generationRef.current) return null;
              return refreshSession({ force: true, replaceSession: true });
            })
            .catch((error) => {
              if (replacementGeneration !== generationRef.current) return;
              if (error?.code === 'REFRESH_REUSE_DETECTED') expireSession(error);
              else if (error?.status === 401) setState(anonymousState());
              else if (typeof error?.code === 'string' && error.code.startsWith('AUTH_')) {
                markCoordinationUnavailable(error);
              } else setState(anonymousState('coordination-unavailable', error));
            });
        }
      };
      channel.onmessageerror = () =>
        markCoordinationUnavailable(
          coordinationError(
            'AUTH_BROADCAST_CHANNEL_UNAVAILABLE',
            'Không thể nhận trạng thái phiên an toàn từ thẻ khác.',
          ),
        );
    } catch (error) {
      markCoordinationUnavailable(error);
    }
    return () => {
      channel?.close();
      if (channelRef.current === channel) channelRef.current = null;
    };
  }, [expireSession, markCoordinationUnavailable, refreshSession]);

  useEffect(() => {
    if (!initialize) {
      setState(anonymousState('anonymous'));
      return undefined;
    }
    if (!channelRef.current) {
      setState(
        anonymousState(
          'coordination-unavailable',
          coordinationErrorRef.current ||
            coordinationError(
              'AUTH_BROADCAST_CHANNEL_UNAVAILABLE',
              'Kênh đồng bộ phiên chưa sẵn sàng.',
            ),
        ),
      );
      return undefined;
    }
    let active = true;
    void refreshSession({ force: true, restore: true })
      .then(() => {
        if (active && tokenRef.current) return;
        if (active && !tokenRef.current)
          setState((previous) =>
            previous.status === 'initializing' ? anonymousState() : previous,
          );
      })
      .catch((error) => {
        if (!active) return;
        if (error?.code === 'REFRESH_REUSE_DETECTED') expireSession(error);
        else if (error?.status === 401) setState(anonymousState());
        else if (typeof error?.code === 'string' && error.code.startsWith('AUTH_')) {
          markCoordinationUnavailable(error);
        } else setState(anonymousState('coordination-unavailable', error));
      });
    return () => {
      active = false;
    };
  }, [expireSession, initialize, markCoordinationUnavailable, refreshSession]);

  useEffect(() => {
    if (state.status !== 'authenticated' || !state.expiresAt) return undefined;
    const delay = Math.max(0, state.expiresAt - Date.now() - 30_000);
    const timer = setTimeout(() => {
      void refreshSession({ force: true }).catch(expireSession);
    }, delay);
    return () => clearTimeout(timer);
  }, [expireSession, refreshSession, state.expiresAt, state.status]);

  const value = useMemo(
    () => ({
      ...state,
      isAuthenticated: state.status === 'authenticated' && Boolean(session.accessToken),
      accessToken: session.accessToken,
      sessionScope: session.sessionScope,
      login,
      logout,
      refreshSession,
      replaceUser,
      expireSession,
      completeGoogleLogin,
      completeGoogleLink,
      reconcileLostGoogleComplete,
    }),
    [
      completeGoogleLink,
      completeGoogleLogin,
      expireSession,
      login,
      logout,
      reconcileLostGoogleComplete,
      refreshSession,
      replaceUser,
      session.accessToken,
      session.sessionScope,
      state,
    ],
  );

  return <AuthRuntimeContext.Provider value={value}>{children}</AuthRuntimeContext.Provider>;
}
