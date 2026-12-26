import { Navigate, Outlet, useLocation, useMatches } from 'react-router';
import { LoadingState } from '../../components/async-state.jsx';
import { useAuthRuntime } from './auth-runtime-context.jsx';
import { isRouteGroupReady } from '../../app/route-readiness.js';

export function RequireAuth({ roles }) {
  const auth = useAuthRuntime();
  const location = useLocation();
  const matches = useMatches();
  const group = matches.findLast((match) => match.handle?.readinessGroup)?.handle.readinessGroup;
  if (!isRouteGroupReady(group)) {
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
            Nhóm chức năng này chưa được nghiệm thu tích hợp. API vẫn là nơi quyết định quyền truy
            cập.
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
