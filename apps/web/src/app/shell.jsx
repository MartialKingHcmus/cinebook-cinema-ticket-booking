import { useEffect, useState } from 'react';
import { Link, matchPath, NavLink, Outlet, useLocation, useMatches } from 'react-router';
import { LoadingState } from '../components/async-state.jsx';
import { ThemeControl } from './theme-provider.jsx';
import { Button } from '../components/ui/button.jsx';
import { Drawer } from '../components/ui/overlay.jsx';
import { customerNavigation, backofficeNavigation } from './navigation.js';
import { useAuthRuntime } from '../features/auth/auth-runtime-context.jsx';
import { isRouteGroupReady } from './route-readiness.js';

function Navigation({ items, onNavigate, label, vertical = false }) {
  return (
    <nav aria-label={label}>
      <ul className={vertical ? 'flex flex-col gap-2' : 'flex flex-wrap gap-2'}>
        {items.map((item) => (
          <li key={item.to}>
            <NavLink
              to={item.to}
              end={item.to === '/'}
              className={({ isActive }) =>
                'inline-flex min-h-11 items-center rounded-control px-3 py-2 font-bold ' +
                (isActive
                  ? 'bg-secondary-background text-secondary-foreground underline decoration-2 underline-offset-4'
                  : 'text-foreground hover:bg-surface-hover')
              }
              onClick={onNavigate}
            >
              {item.label}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}

// Avoid starting public discovery queries in the anonymous client right before
// session restoration replaces QueryClient and remounts SessionBoundary.
// Cap the wait so a stalled refresh or Web Lock never blocks public browsing.
const PUBLIC_DISCOVERY_PATTERNS = ['/movies', '/movies/:movieId', '/showtimes'];
const PUBLIC_BOOTSTRAP_DEFER_MS = 750;

function PublicOutlet({ pathname, initializing }) {
  const [elapsed, setElapsed] = useState(false);
  const defer =
    initializing && PUBLIC_DISCOVERY_PATTERNS.some((pattern) => matchPath(pattern, pathname));
  useEffect(() => {
    if (!defer || elapsed) return undefined;
    const timer = setTimeout(() => setElapsed(true), PUBLIC_BOOTSTRAP_DEFER_MS);
    return () => clearTimeout(timer);
  }, [defer, elapsed]);
  return defer && !elapsed ? <LoadingState label="Đang mở trang…" /> : <Outlet />;
}

export function Shell({ backoffice = false, role }) {
  const [menu, setMenu] = useState(false);
  const location = useLocation();
  const matches = useMatches();
  const auth = useAuthRuntime();
  const [authNotice, setAuthNotice] = useState(null);
  useEffect(() => {
    setMenu(false);
  }, [location.pathname]);
  const items = backoffice
    ? auth.isAuthenticated && auth.user?.roles?.includes(role)
      ? (backofficeNavigation[role] || []).filter((item) => isRouteGroupReady(item.readinessGroup))
      : []
    : customerNavigation;
  const title = backoffice ? 'Điều hành Cinebook' : 'Cinebook';
  return (
    <div className="min-h-screen bg-background text-foreground">
      <a
        className="sr-only focus:not-sr-only focus:block focus:bg-surface focus:p-4"
        href="#main-content"
      >
        Đến nội dung chính
      </a>
      <header className="border-b border-border bg-surface">
        <div className="content-container flex flex-wrap items-center justify-between gap-4 py-4">
          <Link
            to="/"
            className="inline-flex min-h-11 items-center text-xl font-bold text-primary"
            aria-label="Cinebook — Trang chủ"
          >
            cinebook.
          </Link>
          {!backoffice && (
            <div className="hidden md:block">
              <Navigation items={items} label="Điều hướng chính" />
            </div>
          )}
          <ThemeControl />
          {auth.isAuthenticated ? (
            <>
              {isRouteGroupReady('account-profile') ? (
                <Link className="min-h-11 self-center underline" to="/profile">
                  Hồ sơ
                </Link>
              ) : null}
              <Button
                variant="outline"
                type="button"
                onClick={async () => {
                  const result = await auth.logout();
                  setAuthNotice(
                    result.localOnly
                      ? 'Đã xóa phiên trong thẻ này; máy chủ chưa xác nhận đăng xuất.'
                      : 'Đã đăng xuất.',
                  );
                }}
              >
                Đăng xuất
              </Button>
            </>
          ) : (
            <div className="flex items-center gap-3 text-sm">
              <Link className="min-h-11 self-center underline" to="/login">
                Đăng nhập
              </Link>
              <Link className="hidden min-h-11 self-center underline sm:block" to="/register">
                Đăng ký
              </Link>
            </div>
          )}
          <Button
            variant="outline"
            className="md:hidden"
            aria-expanded={menu}
            aria-haspopup="dialog"
            onClick={() => setMenu(true)}
          >
            Menu
          </Button>
        </div>
      </header>
      <div
        className={
          backoffice
            ? 'content-container grid min-w-0 gap-6 py-6 md:grid-cols-[14rem_minmax(0,1fr)]'
            : ''
        }
      >
        {backoffice && (
          <aside className="hidden md:block">
            <h2 className="mb-4 font-bold">{title}</h2>
            <Navigation items={items} label="Điều hướng điều hành" vertical />
          </aside>
        )}
        <main
          id="main-content"
          tabIndex={-1}
          className={backoffice ? 'min-w-0' : 'content-container py-12'}
        >
          {auth.status === 'expired' ? (
            <p
              className="mb-4 rounded-control border border-border bg-surface p-3 text-sm"
              role="status"
            >
              Phiên đã hết hạn hoặc bị thu hồi. Hãy đăng nhập lại để tiếp tục.
            </p>
          ) : null}
          {authNotice ? (
            <p
              className="mb-4 rounded-control border border-border bg-surface p-3 text-sm"
              role="status"
              aria-live="polite"
            >
              {authNotice}
            </p>
          ) : null}
          {backoffice && (
            <nav aria-label="Đường dẫn" className="mb-6">
              <ol className="flex flex-wrap gap-2">
                <li>
                  <Link to="/">Cinebook</Link>
                </li>
                {matches
                  .filter((m) => m.handle?.breadcrumb)
                  .map((m, i, all) => (
                    <li key={m.id}>
                      <span aria-hidden="true"> / </span>
                      <span aria-current={i === all.length - 1 ? 'page' : undefined}>
                        {m.handle.breadcrumb}
                      </span>
                    </li>
                  ))}
              </ol>
            </nav>
          )}
          {backoffice ? (
            <div
              tabIndex={0}
              role="region"
              aria-label="Nội dung điều hành"
              className="max-w-full overflow-x-auto"
            >
              <Outlet />
            </div>
          ) : (
            <PublicOutlet
              pathname={location.pathname}
              initializing={auth.status === 'initializing'}
            />
          )}
        </main>
      </div>
      <footer className="mt-12 border-t border-border">
        <div className="content-container flex flex-wrap justify-between gap-4 py-6 text-small text-muted-foreground">
          <span>cinebook.</span>
          <a className="underline" href="/docs/index.html">
            Tài liệu dự án
          </a>
        </div>
      </footer>
      <Drawer open={menu} title={title} onClose={() => setMenu(false)}>
        <Navigation items={items} onNavigate={() => setMenu(false)} label="Điều hướng di động" />
      </Drawer>
    </div>
  );
}
export function AppShell() {
  return <Shell />;
}
export function BackofficeShell({ role }) {
  return <Shell backoffice role={role} />;
}
