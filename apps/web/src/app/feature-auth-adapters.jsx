import { navigationFor } from './navigation.js';
import { LoadingState } from '../components/async-state.jsx';
import { useMemo } from 'react';
import { Outlet } from 'react-router';
import { AuthContext, useAuth } from './auth-context.js';
import { useAuthRuntime } from '../features/auth/auth-runtime-context.jsx';
import { isRouteGroupReady } from './route-readiness.js';

// Member pages consume the existing context; profile/roles come from Auth runtime,
// while token and QueryClient lifecycle continue to belong to AppProviders.
export function MemberAuthBridge({ children }) {
  const session = useAuth();
  const runtime = useAuthRuntime();
  const value = useMemo(
    () => ({
      ...session,
      user: runtime.isAuthenticated ? runtime.user : null,
      isAuthenticated: runtime.isAuthenticated,
      authStatus: runtime.status,
    }),
    [session, runtime.isAuthenticated, runtime.status, runtime.user],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// Keep valid guest proof flows public without enabling the member components'
// authenticated request branches before the actual Auth/RBAC gate is accepted.
export function PublicBookingBoundary({ children }) {
  const auth = useAuth();
  const allowCustomerSession =
    isRouteGroupReady('customer-booking-session') &&
    auth.isAuthenticated &&
    auth.user?.roles?.includes('customer');
  // Keep navigation permissions separate from the customer-only booking credentials.
  const value = useMemo(
    () =>
      allowCustomerSession
        ? auth
        : {
            ...auth,
            accessToken: null,
            sessionScope: null,
            user: null,
            isAuthenticated: false,
            bookingNavigation: navigationFor(auth.isAuthenticated ? auth.user : null),
          },
    [allowCustomerSession, auth],
  );
  if (auth.authStatus === 'initializing') return <LoadingState label="Đang khôi phục phiên…" />;
  return <AuthContext.Provider value={value}>{children ?? <Outlet />}</AuthContext.Provider>;
}
