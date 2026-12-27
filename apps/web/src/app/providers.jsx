import { useCallback, useEffect, useMemo, useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthContext } from './auth-context.js';
import { apiRequest } from '../lib/api-client.js';
import { LoadingState } from '../components/async-state.jsx';

// Only remember whether to try the HttpOnly cookie on a fresh page load.
const sessionHint = 'cinebook:session';
function hasSession() {
  try {
    return localStorage.getItem(sessionHint) === '1';
  } catch {
    return false;
  }
}
function rememberSession(active) {
  try {
    if (active) localStorage.setItem(sessionHint, '1');
    else localStorage.removeItem(sessionHint);
  } catch {
    /* Storage may be unavailable. The active session stays in memory. */
  }
}

let restoring;
function restoreSession() {
  if (!restoring) {
    const refresh = () => apiRequest('/auth/refresh', { method: 'POST' });
    restoring = (
      navigator.locks ? navigator.locks.request(sessionHint, refresh) : refresh()
    ).finally(() => {
      restoring = undefined;
    });
  }
  return restoring;
}

export function AppProviders({ children }) {
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: 1 } } }),
  );
  const [accessToken, setAccessToken] = useState(null);
  const [user, setUser] = useState(null);
  const [cacheScope, setCacheScope] = useState('');
  const [loading, setLoading] = useState(hasSession);

  const accept = useCallback(
    (data) => {
      if (!data?.accessToken || !data?.user?.id || !Array.isArray(data.user.roles))
        throw new Error('Phản hồi đăng nhập không hợp lệ.');
      queryClient.clear();
      setAccessToken(data.accessToken);
      setUser(data.user);
      setCacheScope(crypto.randomUUID());
      rememberSession(true);
      return data.user;
    },
    [queryClient],
  );

  useEffect(() => {
    if (!loading) return;
    let active = true;
    restoreSession()
      .then(({ data }) => {
        if (active) accept(data);
      })
      .catch((error) => {
        if (active && error.status === 401) rememberSession(false);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [loading, accept]);

  const login = useCallback(
    async (credentials) => {
      const { data } = await apiRequest('/auth/login', { method: 'POST', body: credentials });
      return accept(data);
    },
    [accept],
  );
  const logout = useCallback(async () => {
    try {
      await apiRequest('/auth/logout', { method: 'POST' });
    } finally {
      rememberSession(false);
      queryClient.clear();
      setAccessToken(null);
      setUser(null);
      setCacheScope('');
    }
  }, [queryClient]);
  const auth = useMemo(
    () => ({ accessToken, setAccessToken, user, cacheScope, login, logout }),
    [accessToken, user, cacheScope, login, logout],
  );
  if (loading) return <LoadingState label="Đang khôi phục phiên đăng nhập…" />;
  return (
    <QueryClientProvider client={queryClient}>
      <AuthContext.Provider value={auth}>{children}</AuthContext.Provider>
    </QueryClientProvider>
  );
}
