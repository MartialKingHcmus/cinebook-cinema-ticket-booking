import { useCallback, useMemo, useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthContext } from './auth-context.js';
import { apiRequest } from '../lib/api-client.js';

export function AppProviders({ children }) {
  const [queryClient] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: 1 } } }));
  const [accessToken, setAccessToken] = useState(null);
  const [user, setUser] = useState(null);
  const [cacheScope, setCacheScope] = useState('');
  const login = useCallback(async (credentials) => {
    const { data } = await apiRequest('/auth/login', { method: 'POST', body: credentials });
    if (!data?.accessToken || !data?.user?.id) throw new Error('Phản hồi đăng nhập không hợp lệ.');
    queryClient.clear();
    setAccessToken(data.accessToken);
    setUser(data.user);
    setCacheScope(crypto.randomUUID());
  }, [queryClient]);
  const logout = useCallback(async () => {
    try {
      await apiRequest('/auth/logout', { method: 'POST' });
    } finally {
      queryClient.clear();
      setAccessToken(null);
      setUser(null);
      setCacheScope('');
    }
  }, [queryClient]);
  const auth = useMemo(() => ({ accessToken, setAccessToken, user, cacheScope, login, logout }), [accessToken, user, cacheScope, login, logout]);
  return <QueryClientProvider client={queryClient}><AuthContext.Provider value={auth}>{children}</AuthContext.Provider></QueryClientProvider>;
}
