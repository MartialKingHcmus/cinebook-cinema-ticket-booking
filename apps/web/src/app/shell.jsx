import { useEffect, useRef, useState } from 'react';
import { Film, Menu, Search, Ticket, UserRound, X, Popcorn } from 'lucide-react';
import { Link, Navigate, NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { ThemeControl } from './theme-provider.jsx';
import { useAuthRuntime } from '../features/auth/auth-runtime-context.jsx';
import { isCinemaSeason } from './cinema-season.js';
import { FestivalScene } from '../routes/festival-scene.jsx';
import { TetMotionContext } from './tet-motion-context.js';
import { navigationFor, canOpen } from './navigation.js';

export function Shell({ backoffice: isBackofficeProp = false } = {}) {
  const location = useLocation();
  const navigate = useNavigate();
  const auth = useAuthRuntime();
  const user = auth?.user ?? null;
  const isAuthenticated = Boolean(auth?.isAuthenticated);
  const dialog = useRef(null);
  const [q, setQ] = useState('');
  const home = location.pathname === '/' || location.pathname === '/login';
  const backoffice = isBackofficeProp || /^\/(admin|manager|staff)(\/|$)/.test(location.pathname);
  const navigation = navigationFor(user);
  const { home: destination, links, operations, workOnly, personal } = navigation;
  const season = isCinemaSeason();
  const [motionOverride, setMotionOverride] = useState(null);
  const [systemReduced, setSystemReduced] = useState(
    () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
  const motionEnabled = motionOverride ?? !systemReduced;
  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setSystemReduced(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    if (dialog.current?.open) dialog.current.close();
  }, [location.pathname]);
  useEffect(() => {
    if (location.hash)
      window.setTimeout(
        () =>
          document.getElementById(location.hash.slice(1))?.scrollIntoView({ behavior: 'smooth' }),
        150,
      );
  }, [location.hash]);
  if (isAuthenticated && !canOpen(navigation, location.pathname)) {
    return <Navigate to={destination} replace />;
  }
  function search(event) {
    event.preventDefault();
    navigate('/movies' + (q.trim() ? '?q=' + encodeURIComponent(q.trim()) : ''));
  }
  async function signOut() {
    await auth?.logout?.().catch(() => {});
    navigate('/', { replace: true });
  }
  return (
    <TetMotionContext.Provider value={motionEnabled}>
      <div
        className="cine-app min-h-screen bg-background text-foreground"
        data-season={season || undefined}
        data-motion={motionEnabled ? 'on' : 'off'}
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
          {season && (
            <div className="tet-lanterns" aria-hidden="true">
              {Array.from({ length: 13 }, (_, index) => (
                <i key={index} />
              ))}
            </div>
          )}
          <nav aria-label="Điều hướng chính" className="cine-header-nav">
            <div className="cine-header-left">
              <button
                type="button"
                className="cine-menu-trigger"
                aria-label="Menu"
                aria-haspopup="dialog"
                onClick={() => dialog.current?.showModal()}
              >
                <Menu size={23} aria-hidden="true" />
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
        <dialog
          ref={dialog}
          className="cine-menu"
          aria-labelledby="cine-menu-heading"
          onClick={(event) => {
            if (event.target === event.currentTarget) dialog.current?.close();
          }}
        >
          <div className="cine-menu-body">
            <div className="flex items-center justify-between">
              <h2 id="cine-menu-heading" className="cine-logo">
                <Film size={26} aria-hidden="true" /> Cinebook
              </h2>
              <button
                className="cine-menu-trigger"
                type="button"
                onClick={() => dialog.current?.close()}
                aria-label="Đóng menu"
              >
                <X size={24} />
              </button>
            </div>
            {!workOnly && (
              <form
                onSubmit={(event) => {
                  search(event);
                  dialog.current?.close();
                }}
                className="cine-search cine-menu-search"
              >
                <Search size={19} aria-hidden="true" />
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
            <ul>
              {links.map(([to, label], i) => (
                <li key={to + i}>
                  <NavLink to={to} end={to === '/'} onClick={() => dialog.current?.close()}>
                    {label}
                  </NavLink>
                </li>
              ))}
            </ul>
            {season && (
              <button
                type="button"
                className="tet-motion-toggle"
                aria-pressed={motionEnabled}
                onClick={() => setMotionOverride(!motionEnabled)}
              >
                {motionEnabled ? 'Tắt hiệu ứng hoa mai' : 'Bật hiệu ứng hoa mai'}
              </button>
            )}
            <ThemeControl />
          </div>
        </dialog>
        {(backoffice || workOnly) && (
          <aside className="cine-ops-nav content-container" aria-label="Điều hướng vận hành">
            {operations.map(([to, label], i) => (
              <NavLink key={to + i} to={to}>
                {label}
              </NavLink>
            ))}
          </aside>
        )}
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
