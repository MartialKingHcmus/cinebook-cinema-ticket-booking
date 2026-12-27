import { useEffect, useState } from 'react';
import {
  Armchair,
  BadgeDollarSign,
  BarChart3,
  Building2,
  CalendarClock,
  CalendarRange,
  Clapperboard,
  ClipboardList,
  Film,
  Home,
  Menu,
  Moon,
  Popcorn,
  QrCode,
  Search,
  Sparkles,
  Sun,
  Tags,
  Ticket,
  UserRound,
  Users,
  X,
} from 'lucide-react';
import { Link, Navigate, NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { useTheme } from './theme-provider.jsx';
import { useAuthRuntime } from '../features/auth/auth-runtime-context.jsx';
import { isCinemaSeason } from './cinema-season.js';
import { FestivalScene } from '../routes/festival-scene.jsx';
import { TetLanternGarland } from '../routes/TetLanternGarland.jsx';
import { TetMotionContext } from './tet-motion-context.js';
import { canOpen, iconKeyForPath, navigationFor } from './navigation.js';

const SIDEBAR_ICONS = {
  home: Home,
  movies: Clapperboard,
  showtimes: CalendarClock,
  lookup: Search,
  'my-bookings': Ticket,
  'check-in': QrCode,
  reports: BarChart3,
  'manager-showtimes': CalendarRange,
  bookings: ClipboardList,
  genres: Tags,
  cinemas: Building2,
  rooms: Armchair,
  combos: Popcorn,
  pricing: BadgeDollarSign,
  users: Users,
};

function NavIcon({ path }) {
  const IconComponent = SIDEBAR_ICONS[iconKeyForPath(path)] ?? Film;
  return <IconComponent size={20} className="cine-sidebar-icon" aria-hidden="true" />;
}

export function Shell({ backoffice: isBackofficeProp = false } = {}) {
  const location = useLocation();
  const navigate = useNavigate();
  const auth = useAuthRuntime();
  const theme = useTheme();
  const user = auth?.user ?? null;
  const isAuthenticated = Boolean(auth?.isAuthenticated);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [q, setQ] = useState('');
  const home = location.pathname === '/' || location.pathname === '/login';
  const navigation = navigationFor(user);
  const { home: destination, sections, workOnly, personal } = navigation;
  const season = isCinemaSeason();
  const [motionOverride, setMotionOverride] = useState(null);
  const [systemReduced, setSystemReduced] = useState(
    () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
  const motionEnabled = motionOverride ?? !systemReduced;
  const isDark = theme?.isDark ?? true;

  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setSystemReduced(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    setMobileMenuOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    function onKeyDown(event) {
      if (event.key === 'Escape') setMobileMenuOpen(false);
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
        <div className="cine-sky" aria-hidden="true" />
        {season && (
          <div className="tet-global-effects">
            <FestivalScene key={location.pathname} ambient />
          </div>
        )}
        <a href="#main-content" className="cine-skip">
          Đến nội dung chính
        </a>

        <header className="cine-header">
          {season && <TetLanternGarland />}
          <nav aria-label="Điều hướng chính" className="cine-header-nav">
            <div className="cine-header-left">
              <button
                type="button"
                className="cine-menu-trigger cine-mobile-menu-btn"
                aria-label="Mở menu điều hướng"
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
            </div>

            <Link to={destination} className="cine-logo">
              <Film aria-hidden="true" size={28} />
              <span>
                Cine<span>book</span>
              </span>
            </Link>

            <div className="cine-header-right">
              {!workOnly && (
                <Link to="/#bap-nuoc" className="cine-snacks">
                  <Popcorn size={19} aria-hidden="true" /> Bắp nước
                </Link>
              )}
              {!workOnly && (
                <Link to="/movies" className="cine-book-action sweep">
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

        {/* Mobile backdrop when drawer is open */}
        {mobileMenuOpen && (
          <div
            className="cine-sidebar-backdrop"
            aria-hidden="true"
            onClick={() => setMobileMenuOpen(false)}
          />
        )}

        {/* Unified Hover-Expandable Sidebar (Customer, Staff, Manager & Admin) */}
        <aside
          className={`cine-sidebar ${mobileMenuOpen ? 'is-mobile-open' : ''}`}
          aria-label="Thanh điều hướng bên trái"
        >
          <div className="cine-sidebar-mobile-head">
            <span className="cine-logo">
              <Film size={22} aria-hidden="true" /> Cinebook
            </span>
            <button
              type="button"
              className="cine-sidebar-close"
              aria-label="Đóng menu"
              onClick={() => setMobileMenuOpen(false)}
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

          <nav className="cine-sidebar-scroll" aria-label="Danh mục trang">
            {(sections ?? []).map((section, sectionIdx) => (
              <div key={section.id} className="cine-sidebar-group">
                {sectionIdx > 0 && <div className="cine-sidebar-divider" aria-hidden="true" />}
                <p className="cine-sidebar-section-title">{section.title}</p>
                <ul className="cine-sidebar-list">
                  {section.items.map(([to, label], itemIdx) => (
                    <li key={to + itemIdx}>
                      <NavLink
                        to={to}
                        end={to === '/'}
                        title={label}
                        onClick={() => setMobileMenuOpen(false)}
                        className={({ isActive }) =>
                          `cine-sidebar-link ${isActive ? 'is-active' : ''}`
                        }
                      >
                        <span className="cine-sidebar-icon-slot">
                          <NavIcon path={to} />
                        </span>
                        <span className="cine-sidebar-label">{label}</span>
                      </NavLink>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>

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

        <main
          id="main-content"
          className={home ? 'cine-main' : 'cine-main content-container py-10 sm:py-14'}
        >
          <Outlet />
        </main>

        {!workOnly && (
          <footer className="cine-footer">
            <div className="content-container cine-footer-grid">
              <div>
                <Link className="cine-logo" to="/">
                  <Film size={27} aria-hidden="true" /> Cinebook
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
                {personal && <Link to="/account/bookings">Vé của tôi</Link>}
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
    </TetMotionContext.Provider>
  );
}

export function AppShell() {
  return <Shell />;
}

export function BackofficeShell({ role }) {
  return <Shell backoffice role={role} />;
}
