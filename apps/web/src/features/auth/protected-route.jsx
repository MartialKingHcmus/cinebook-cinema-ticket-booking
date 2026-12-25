import { Navigate, Outlet, useLocation } from 'react-router';
import { LoadingState } from '../../components/async-state.jsx';
import { useAuthRuntime } from './auth-runtime-context.jsx';

// Keep false until the provisional M07 contract and actual Auth/RBAC path pass owner review and E2E.
export const AUTH_PROTECTED_ROUTES_VERIFIED = false;

export function RequireAuth({ roles, enabled = AUTH_PROTECTED_ROUTES_VERIFIED }) {
  const auth = useAuthRuntime();
  const location = useLocation();
  if (!enabled) {
    return (
      <main id="main-content" tabIndex={-1} className="content-container py-12 text-foreground">
        <section
          className="mx-auto max-w-xl rounded-card border border-border bg-surface p-6"
          aria-labelledby="auth-gate-title"
        >
          <h1 id="auth-gate-title" className="text-xl font-bold">
            Khu vực này đang khóa an toàn
          </h1>
          <p className="mt-3 text-muted-foreground">
            Auth/RBAC đang dùng contract provisional và chưa qua kiểm chứng tích hợp thực tế. API
            vẫn là nơi quyết định quyền truy cập.
          </p>
        </section>
      </main>
    );
  }
  if (auth.status === 'initializing') return <LoadingState label="Đang khôi phục phiên…" />;
  if (!auth.isAuthenticated) {
    return (
      <Navigate
        to="/login"
        replace
        state={{ from: location.pathname + location.search + location.hash }}
      />
    );
  }
  if (roles?.length && !roles.some((role) => auth.user?.roles?.includes(role))) {
    return (
      <main id="main-content" className="content-container py-12 text-foreground">
        <section
          className="mx-auto max-w-xl rounded-card border border-border bg-surface p-6"
          role="alert"
        >
          <h1 className="text-xl font-bold">Không đủ quyền</h1>
          <p className="mt-3 text-muted-foreground">
            Vai trò hiện tại không cho phép mở khu vực này.
          </p>
        </section>
      </main>
    );
  }
  return <Outlet />;
}
