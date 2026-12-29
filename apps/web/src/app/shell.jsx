import { useEffect, useRef, useState } from 'react';
import {
  Armchair,
  BadgeDollarSign,
  BarChart3,
  Building2,
  CalendarClock,
  CalendarDays,
  Clapperboard,
  ClipboardList,
  Film,
  House,
  LogIn,
  LogOut,
  Menu,
  Moon,
  Popcorn,
  ScanLine,
  Search,
  Sparkles,
  Sun,
  Tags,
  Ticket,
  TicketCheck,
  UserRound,
  Users,
  X,
} from 'lucide-react';
import {
  Link,
  matchPath,
  Navigate,
  NavLink,
  Outlet,
  useLocation,
  useMatches,
  useNavigate,
} from 'react-router';
import { LoadingState } from '../components/async-state.jsx';
import { useTheme } from './theme-provider.jsx';
import { useAuthRuntime } from '../features/auth/auth-runtime-context.jsx';
import { isCinemaSeason } from './cinema-season.js';
import { FestivalScene } from '../routes/festival-scene.jsx';
import { TetHeaderAccent, TetLanternGarland } from '../routes/TetLanternGarland.jsx';
import { TetMotionContext } from './tet-motion-context.js';
import { canOpen, navigationFor } from './navigation.js';

const menuIcons = {
  '/': House,
  '/movies': Film,
  '/showtimes': CalendarDays,
  '/account/bookings': TicketCheck,
  '/bookings': Search,
  '/staff/check-ins': ScanLine,
  '/manager/reports': BarChart3,
  '/manager/showtimes': CalendarClock,
  '/admin/showtimes': CalendarClock,
  '/admin/reports': BarChart3,
  '/manager/bookings': ClipboardList,
  '/admin/movies': Clapperboard,
  '/admin/genres': Tags,
  '/admin/cinemas': Building2,
  '/admin/rooms': Armchair,
  '/admin/combos': Popcorn,
  '/admin/pricing': BadgeDollarSign,
  '/admin/bookings': ClipboardList,
  '/admin/users': Users,
  '/profile': UserRound,
  '/login': LogIn,
};

function Brand() {
  return <img src="/cinebook-tet.svg" alt="Cinebook" width="1224" height="336" />;
}

function SidebarLinks({ links, operations, profile, authenticated, close, onLogout }) {
  const tickets = (path) => path === '/bookings' || path === '/account/bookings';
  const groups = [
    [
      'Khám phá',
      links.filter(([path]) => !tickets(path) && !operations.some(([op]) => op === path)),
    ],
    ['Đặt vé', links.filter(([path]) => tickets(path))],
    ['Vận hành', operations.filter(([path]) => !tickets(path))],
    [
      'Tài khoản',
      authenticated ? (profile ? [['/profile', 'Hồ sơ']] : []) : [['/login', 'Đăng nhập']],
    ],
  ];

  const visibleGroups = groups.filter(
    ([title, items]) => items.length > 0 || (title === 'Tài khoản' && authenticated),
  );

  return (
    <nav className="cine-sidebar-scroll" aria-label="Menu chính">
      {visibleGroups.map(([title, items], groupIdx) => {
        const logout = title === 'Tài khoản' && authenticated;
        return (
          <section key={title} className="cine-sidebar-group">
            {groupIdx > 0 && <div className="cine-sidebar-divider" aria-hidden="true" />}
            <p className="cine-sidebar-section-title">{title}</p>
            <ul className="cine-sidebar-list">
              {items.map(([to, label]) => {
                const Icon = menuIcons[to] ?? Ticket;
                return (
                  <li key={to}>
                    <NavLink
                      to={to}
                      end={to === '/'}
                      title={label}
                      onClick={close}
                      className={({ isActive }) =>
                        `cine-sidebar-link ${isActive ? 'is-active' : ''}`
                      }
                    >
                      <span className="cine-sidebar-icon-slot">
                        <Icon size={20} className="cine-sidebar-icon" aria-hidden="true" />
                      </span>
                      <span className="cine-sidebar-label">{label}</span>
                    </NavLink>
                  </li>
                );
              })}
              {logout && (
                <li>
                  <button
                    type="button"
                    title="Đăng xuất"
                    aria-label="Đăng xuất khỏi phiên"
                    className="cine-sidebar-link"
                    onClick={() => {
                      close();
                      onLogout();
                    }}
                  >
                    <span className="cine-sidebar-icon-slot">
                      <LogOut size={20} className="cine-sidebar-icon" aria-hidden="true" />
                    </span>
                    <span className="cine-sidebar-label">Đăng xuất</span>
                  </button>
                </li>
              )}
            </ul>
          </section>
        );
      })}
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

const BACKOFFICE_AREA_LABELS = {
  admin: 'Quản trị',
  manager: 'Quản lý',
  staff: 'Nhân viên',
};

export function Shell({ backoffice: isBackofficeProp = false, role: backofficeRole } = {}) {
  const location = useLocation();
  const matches = useMatches();
  const navigate = useNavigate();
  const auth = useAuthRuntime();
  const theme = useTheme();
  const user = auth?.user ?? null;
  const isAuthenticated = Boolean(auth?.isAuthenticated);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const mobileTrigger = useRef(null);
  const mobileClose = useRef(null);
  function closeMobileMenu() {
    setMobileMenuOpen(false);
    mobileTrigger.current?.focus();
  }
  const [q, setQ] = useState('');
  const home =
    location.pathname === '/' ||
    location.pathname === '/login' ||
    location.pathname === '/register';
  const navigation = navigationFor(user);
  const { home: destination, links, operations, workOnly, history, profile } = navigation;
  const season = isCinemaSeason();
  const [motionOverride, setMotionOverride] = useState(null);
  const [systemReduced, setSystemReduced] = useState(
    () =>
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
  const motionEnabled = !systemReduced && (motionOverride ?? true);
  const isDark = theme?.isDark ?? true;

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setSystemReduced(media.matches);
    media.addEventListener?.('change', update);
    return () => media.removeEventListener?.('change', update);
  }, []);

  useEffect(() => {
    setMobileMenuOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    mobileClose.current?.focus();
    function onKeyDown(event) {
      if (event.key === 'Escape') closeMobileMenu();
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [mobileMenuOpen]);

  useEffect(() => {
    if (location.hash) {
      window.setTimeout(
        () =>
          document.getElementById(location.hash.slice(1))?.scrollIntoView({ behavior: 'smooth' }),
        150,
      );
    }
  }, [location.hash]);

  if (isAuthenticated && !canOpen(navigation, location.pathname)) {
    return <Navigate to={destination} replace />;
  }

  function search(event) {
    event.preventDefault();
    navigate('/movies' + (q.trim() ? '?q=' + encodeURIComponent(q.trim()) : ''));
    setMobileMenuOpen(false);
  }

  async function signOut() {
    await auth?.logout?.().catch(() => {});
    navigate('/', { replace: true });
  }

  return (
    <TetMotionContext.Provider value={motionEnabled}>
      <div
        className="cine-app cine-app-with-sidebar min-h-screen bg-background text-foreground"
        data-season={season || undefined}
        data-motion={motionEnabled ? 'on' : 'off'}
        data-backoffice={isBackofficeProp || undefined}
      >
        <div className="cine-sky print:hidden" aria-hidden="true" />
        {season && (
          <div className="tet-global-effects print:hidden">
            <FestivalScene key={location.pathname} ambient />
          </div>
        )}
        <a href="#main-content" className="cine-skip print:hidden">
          Đến nội dung chính
        </a>

        <header className="cine-header print:hidden">
          {season && <TetLanternGarland />}
          <nav aria-label="Điều hướng chính" className="cine-header-nav">
            <div className="cine-header-left">
              <button
                type="button"
                ref={mobileTrigger}
                aria-controls="cine-sidebar"
                className="cine-menu-trigger cine-mobile-menu-btn"
                aria-label={mobileMenuOpen ? 'Đóng menu điều hướng' : 'Mở menu điều hướng'}
                aria-expanded={mobileMenuOpen}
                onClick={() => setMobileMenuOpen((prev) => !prev)}
              >
                {mobileMenuOpen ? (
                  <X size={22} aria-hidden="true" />
                ) : (
                  <Menu size={22} aria-hidden="true" />
                )}
                <span>Menu</span>
              </button>
              {!workOnly && (
                <form
                  onSubmit={search}
                  className="cine-search"
                  hidden={location.pathname === '/movies'}
                >
                  <Search size={19} aria-hidden="true" />
                  <input
                    aria-label="Tìm phim"
                    value={q}
                    onChange={(event) => setQ(event.target.value)}
                    placeholder="Tìm phim"
                  />
                  <button type="submit" className="sr-only">
                    Tìm
                  </button>
                </form>
              )}
              {season && !workOnly && <TetHeaderAccent kind="cloud" />}
            </div>

            <Link to={destination} className="cine-logo">
              <Brand />
            </Link>

            <div className="cine-header-right">
              {season && !workOnly && <TetHeaderAccent kind="burst" />}
              {!workOnly && (
                <Link to="/#bap-nuoc" className="cine-snacks">
                  <Popcorn size={19} aria-hidden="true" /> Bắp nước
                </Link>
              )}
              {!workOnly && (
                <Link to="/movies" className="cine-book-action sweep" aria-label="Đặt vé">
                  <Ticket size={19} aria-hidden="true" /> <span>Đặt vé</span>
                </Link>
              )}
              {isAuthenticated ? (
                <button
                  type="button"
                  onClick={signOut}
                  className="cine-account"
                  aria-label="Đăng xuất"
                >
                  <UserRound size={20} aria-hidden="true" />
                  <span>Đăng xuất</span>
                </button>
              ) : (
                <Link to="/login" className="cine-account" aria-label="Đăng nhập">
                  <UserRound size={20} aria-hidden="true" />
                  <span>Đăng nhập</span>
                </Link>
              )}
            </div>
          </nav>
        </header>

        {mobileMenuOpen && (
          <div
            className="cine-sidebar-backdrop print:hidden"
            aria-hidden="true"
            onClick={closeMobileMenu}
          />
        )}

        <aside
          id="cine-sidebar"
          className={`cine-sidebar print:hidden ${mobileMenuOpen ? 'is-mobile-open' : ''}`}
          aria-label="Thanh điều hướng bên trái"
        >
          <div className="cine-sidebar-mobile-head">
            <span className="cine-logo">
              <Brand />
            </span>
            <button
              type="button"
              ref={mobileClose}
              className="cine-sidebar-close"
              aria-label="Đóng menu"
              onClick={closeMobileMenu}
            >
              <X size={20} aria-hidden="true" />
            </button>
          </div>

          {!workOnly && (
            <form onSubmit={search} className="cine-search cine-sidebar-search">
              <Search size={18} aria-hidden="true" />
              <input
                aria-label="Tìm phim trong menu"
                value={q}
                onChange={(event) => setQ(event.target.value)}
                placeholder="Tìm phim"
              />
              <button type="submit" className="sr-only">
                Tìm
              </button>
            </form>
          )}

          {!workOnly && (
            <Link to="/#bap-nuoc" className="cine-sidebar-snacks" onClick={closeMobileMenu}>
              <Popcorn size={19} aria-hidden="true" /> Bắp nước
            </Link>
          )}

          <SidebarLinks
            links={links}
            operations={operations}
            profile={profile}
            authenticated={isAuthenticated}
            close={() => {
              if (mobileMenuOpen) closeMobileMenu();
            }}
            onLogout={signOut}
          />

          {/* Quick 1-click Icon Toggles (Tet Effects + Light/Dark Theme) */}
          <div className="cine-sidebar-footer">
            {season && (
              <button
                type="button"
                className={`cine-sidebar-action ${motionEnabled ? 'is-on' : ''}`}
                aria-pressed={motionEnabled}
                aria-label={motionEnabled ? 'Tắt hiệu ứng lễ hội' : 'Bật hiệu ứng lễ hội'}
                title={motionEnabled ? 'Tắt hiệu ứng lễ hội' : 'Bật hiệu ứng lễ hội'}
                onClick={() => setMotionOverride(!motionEnabled)}
              >
                <span className="cine-sidebar-icon-slot">
                  <Sparkles size={19} className="cine-sidebar-icon" aria-hidden="true" />
                </span>
                <span className="cine-sidebar-label">
                  {motionEnabled ? 'Hiệu ứng: Bật' : 'Hiệu ứng: Tắt'}
                </span>
              </button>
            )}

            <button
              type="button"
              className="cine-sidebar-action"
              aria-label={isDark ? 'Chuyển sang giao diện sáng' : 'Chuyển sang giao diện tối'}
              title={isDark ? 'Chuyển sang giao diện sáng' : 'Chuyển sang giao diện tối'}
              onClick={() => theme?.toggleTheme?.()}
            >
              <span className="cine-sidebar-icon-slot">
                {isDark ? (
                  <Sun size={19} className="cine-sidebar-icon" aria-hidden="true" />
                ) : (
                  <Moon size={19} className="cine-sidebar-icon" aria-hidden="true" />
                )}
              </span>
              <span className="cine-sidebar-label">
                {isDark ? 'Giao diện sáng' : 'Giao diện tối'}
              </span>
            </button>
          </div>
        </aside>

        <div className="cine-main-area">
          <main
            id="main-content"
            tabIndex={-1}
            className={
              home
                ? 'cine-main print:m-0 print:p-0'
                : 'cine-main content-container py-10 sm:py-14 print:m-0 print:max-w-none print:p-0'
            }
          >
            {auth?.status === 'expired' ? (
              <p
                className="mb-4 rounded-control border border-border bg-surface p-3 text-sm"
                role="status"
              >
                Phiên đã hết hạn hoặc bị thu hồi. Hãy đăng nhập lại để tiếp tục.
              </p>
            ) : null}
            {isBackofficeProp && (
              <nav aria-label="Đường dẫn" className="mb-4 text-xs text-muted-foreground">
                <ol className="flex flex-wrap items-center gap-1.5">
                  <li>{BACKOFFICE_AREA_LABELS[backofficeRole] ?? 'Vận hành'}</li>
                  {matches
                    .map((match) => match.handle?.breadcrumb)
                    .filter(Boolean)
                    .map((crumb) => (
                      <li key={crumb} className="flex items-center gap-1.5">
                        <span aria-hidden="true">/</span>
                        <span className="font-medium text-foreground">{crumb}</span>
                      </li>
                    ))}
                </ol>
              </nav>
            )}
            {isBackofficeProp ? (
              <Outlet />
            ) : (
              <PublicOutlet
                pathname={location.pathname}
                initializing={auth?.status === 'initializing'}
              />
            )}
          </main>

          {!workOnly && (
            <footer className="cine-footer print:hidden">
              <div className="content-container cine-footer-grid">
                <div>
                  <Link className="cine-logo" to="/">
                    <Brand />
                  </Link>
                  <p>Đặt vé xem phim trực tuyến.</p>
                </div>
                <div>
                  <h2>Khám phá</h2>
                  <Link to="/movies">Danh mục phim</Link>
                  <Link to="/showtimes">Lịch chiếu</Link>
                </div>
                <div>
                  <h2>Vé của bạn</h2>
                  <Link to="/bookings">Tra cứu đơn đặt</Link>
                  {history && <Link to="/account/bookings">Vé của tôi</Link>}
                </div>
              </div>
              <div className="content-container cine-footer-bottom">
                Cinebook · Đồ án đặt vé xem phim{' '}
                <span className="cine-credit">
                  Bầu trời: ESO/S. Brunier, CC BY 4.0 — tài nguyên tham chiếu Medi-Cine.
                </span>
              </div>
            </footer>
          )}
        </div>
      </div>
    </TetMotionContext.Provider>
  );
}

export function AppShell() {
  return <Shell />;
}

export function BackofficeShell({ role }) {
  return <Shell backoffice role={role} />;
}
