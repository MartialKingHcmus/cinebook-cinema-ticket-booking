import { useCallback, useMemo, useRef, useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthContext } from './auth-context.js';
import { AuthRuntimeProvider } from '../features/auth/auth-provider.jsx';
import { MemberAuthBridge } from './feature-auth-adapters.jsx';

function createQueryClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: 1 } } });
}

function createSessionScope() {
  const secureCrypto = globalThis.crypto;
  if (!secureCrypto?.getRandomValues) {
    throw new Error('Secure randomness is required to create a session cache scope.');
  }

  const bytes = secureCrypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function normalizeAccessToken(accessToken) {
  if (accessToken == null) return null;
  if (typeof accessToken !== 'string' || accessToken.trim() === '') {
    throw new TypeError('An access token must be a non-empty string.');
  }
  return accessToken;
}

function SessionBoundary({ children }) {
  return children;
}

export function AppProviders({ children, initializeAuth = true }) {
  const [session, setSession] = useState(() => ({
    accessToken: null,
    sessionScope: null,
    queryClient: createQueryClient(),
  }));
  const sessionRef = useRef(session);

  const transitionSession = useCallback((accessToken, { force = false } = {}) => {
    const normalizedToken = normalizeAccessToken(accessToken);
    const current = sessionRef.current;
    if (!force && current.accessToken === normalizedToken) return;

    const next = {
      accessToken: normalizedToken,
      sessionScope: normalizedToken ? createSessionScope() : null,
      queryClient: createQueryClient(),
    };

    sessionRef.current = next;
    void current.queryClient.cancelQueries();
    current.queryClient.clear();
    setSession(next);
  }, []);

  const setAccessToken = useCallback(
    (nextAccessToken) => {
      const currentToken = sessionRef.current.accessToken;
      const resolvedToken =
        typeof nextAccessToken === 'function' ? nextAccessToken(currentToken) : nextAccessToken;
      transitionSession(resolvedToken);
    },
    [transitionSession],
  );

  const refreshAccessToken = useCallback((accessToken) => {
    const normalizedToken = normalizeAccessToken(accessToken);
    if (!normalizedToken) {
      throw new TypeError('A refreshed session requires an access token.');
    }
    const current = sessionRef.current;
    if (!current.accessToken) {
      throw new TypeError('A session must be initialized before its token can be refreshed.');
    }
    if (current.accessToken === normalizedToken) return;
    const next = { ...current, accessToken: normalizedToken };
    sessionRef.current = next;
    setSession(next);
  }, []);

  // This only establishes the in-memory token/cache boundary. It does not validate
  // JWT claims or roles; call it only after an accepted Auth endpoint succeeds.
  const startSession = useCallback(
    (accessToken) => {
      const normalizedToken = normalizeAccessToken(accessToken);
      if (!normalizedToken) {
        throw new TypeError('A session requires an access token from an accepted Auth response.');
      }
      transitionSession(normalizedToken, { force: true });
    },
    [transitionSession],
  );

  const endSession = useCallback(
    () => transitionSession(null, { force: true }),
    [transitionSession],
  );

  const auth = useMemo(
    () => ({
      accessToken: session.accessToken,
      sessionScope: session.sessionScope,
      setAccessToken,
      refreshAccessToken,
      startSession,
      endSession,
    }),
    [
      endSession,
      refreshAccessToken,
      session.accessToken,
      session.sessionScope,
      setAccessToken,
      startSession,
    ],
  );

  return (
    <QueryClientProvider client={session.queryClient}>
      <AuthContext.Provider value={auth}>
        <AuthRuntimeProvider initialize={initializeAuth}>
          <MemberAuthBridge>
            <SessionBoundary key={session.sessionScope ?? 'anonymous'}>{children}</SessionBoundary>
          </MemberAuthBridge>
        </AuthRuntimeProvider>
      </AuthContext.Provider>
    </QueryClientProvider>
  );
}
