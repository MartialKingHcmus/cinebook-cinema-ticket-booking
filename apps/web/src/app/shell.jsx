import { useEffect, useRef, useState } from 'react';
import { Film, Menu, Search, Ticket, UserRound, X, Popcorn } from 'lucide-react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { ThemeControl } from './theme-provider.jsx';
import { useAuth } from './auth-context.js';
import { isCinemaSeason } from './cinema-season.js';

const customerLinks = [['/', 'Trang chủ'], ['/movies', 'Phim'], ['/showtimes', 'Lịch chiếu'], ['/bookings', 'Tra cứu vé'], ['/account/bookings', 'Vé của tôi']];
const adminLinks = [['/admin/movies', 'Phim'], ['/admin/genres', 'Thể loại'], ['/admin/cinemas', 'Rạp'], ['/admin/rooms', 'Phòng chiếu'], ['/admin/combos', 'Combo'], ['/admin/pricing', 'Giá vé'], ['/admin/bookings', 'Đơn đặt'], ['/manager/reports', 'Báo cáo']];
const managerLinks = [['/manager/showtimes', 'Suất chiếu'], ['/manager/bookings', 'Đơn đặt'], ['/manager/reports', 'Báo cáo']];
const staffLinks = [['/staff/check-ins', 'Soát vé']];

function availableLinks(user) {
  const roles = Array.isArray(user?.roles) ? user.roles.map((role) => String(role).toLowerCase()) : [];
  return [...customerLinks, ...(roles.includes('admin') ? adminLinks : []), ...(roles.includes('manager') || roles.includes('admin') ? managerLinks : []), ...(roles.includes('staff') || roles.includes('manager') || roles.includes('admin') ? staffLinks : [])];
}

export function AppShell() {
  const location = useLocation();
  const navigate = useNavigate();
  const { user, accessToken, logout } = useAuth();
  const dialog = useRef(null);
  const [q, setQ] = useState('');
  const home = location.pathname === '/' || location.pathname === '/login';
  const season = isCinemaSeason();
  const backoffice = /^\/(admin|manager|staff)(\/|$)/.test(location.pathname);
  const links = availableLinks(user);
  useEffect(() => { if (dialog.current?.open) dialog.current.close(); }, [location.pathname]);
  useEffect(() => { if (location.hash) window.setTimeout(() => document.getElementById(location.hash.slice(1))?.scrollIntoView({behavior:'smooth'}),150); }, [location.hash]);
  function search(event) {
    event.preventDefault();
    navigate('/movies' + (q.trim() ? '?q=' + encodeURIComponent(q.trim()) : ''));
  }
  function signOut() {
    void logout?.().catch(() => {});
    navigate('/');
  }
  return (
    <div className="cine-app min-h-screen bg-background text-foreground" data-season={season||undefined}><div className="cine-sky" aria-hidden="true"/>
      <a href="#main-content" className="cine-skip">Đến nội dung chính</a>
      <header className="cine-header">{season&&<div className="cine-garland" aria-hidden="true">{Array.from({length:38},(_,i)=><span className="garland-glow" key={i} style={{left:(i*39+18)+'px',top:(16+(i*7)%21)+'px','--glow':['#ffc55c','#ffe3a3','#ffb35c','#ff6b78','#ffd98a'][i%5],animationDelay:(-(i*.83)%2.8)+'s'}}/>)}</div>}
        <nav aria-label="Điều hướng chính" className="cine-header-nav">
          <div className="cine-header-left">
            <button type="button" className="cine-menu-trigger" aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}><Menu size={23} aria-hidden="true" /><span>Menu</span></button>
            <form onSubmit={search} className="cine-search" hidden={location.pathname==='/movies'}><Search size={19} aria-hidden="true" /><input aria-label="Tìm phim" value={q} onChange={(event) => setQ(event.target.value)} placeholder="Tìm phim" /><button type="submit" className="sr-only">Tìm</button></form>
          </div>
          <Link to="/" className="cine-logo"><Film aria-hidden="true" size={28} /><span>Cine<span>book</span></span></Link>
          <div className="cine-header-right">
            <Link to="/#bap-nuoc" className="cine-snacks"><Popcorn size={19} aria-hidden="true"/> Bắp nước</Link>
            <Link to="/movies" className="cine-book-action sweep"><Ticket size={19} aria-hidden="true" /> <span>Đặt vé</span></Link>
            {accessToken ? <button type="button" onClick={signOut} className="cine-account"><UserRound size={20} aria-hidden="true" /><span>Đăng xuất</span></button> : <Link to="/login" className="cine-account"><UserRound size={20} aria-hidden="true" /><span>Đăng nhập</span></Link>}
          </div>
        </nav>
      </header>
      <dialog ref={dialog} className="cine-menu" aria-labelledby="cine-menu-heading" onClick={(event) => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
        <div className="cine-menu-body">
          <div className="flex items-center justify-between"><h2 id="cine-menu-heading" className="cine-logo"><Film size={26} aria-hidden="true" /> Cinebook</h2><button className="cine-menu-trigger" type="button" onClick={() => dialog.current?.close()} aria-label="Đóng menu"><X size={24} /></button></div>
          <form onSubmit={(event) => { search(event); dialog.current?.close(); }} className="cine-search cine-menu-search"><Search size={19} aria-hidden="true" /><input aria-label="Tìm phim trong menu" value={q} onChange={(event) => setQ(event.target.value)} placeholder="Tìm phim" /><button type="submit" className="sr-only">Tìm</button></form>
          <ul>{links.map(([to, label], i) => <li key={to + i}><NavLink to={to} end={to === '/'} onClick={() => dialog.current?.close()}>{label}</NavLink></li>)}</ul>
          <ThemeControl />
        </div>
      </dialog>
      {backoffice && <aside className="cine-ops-nav content-container" aria-label="Điều hướng vận hành">{links.slice(customerLinks.length).map(([to, label], i) => <NavLink key={to + i} to={to}>{label}</NavLink>)}</aside>}
      <main id="main-content" className={home ? 'cine-main' : 'cine-main content-container py-10 sm:py-14'}><Outlet /></main>
      <footer className="cine-footer"><div className="content-container cine-footer-grid"><div><Link className="cine-logo" to="/"><Film size={27} aria-hidden="true" /> Cinebook</Link><p>Đặt vé xem phim trực tuyến.</p></div><div><h2>Khám phá</h2><Link to="/movies">Danh mục phim</Link><Link to="/showtimes">Lịch chiếu</Link></div><div><h2>Vé của bạn</h2><Link to="/bookings">Tra cứu đơn đặt</Link><Link to="/account/bookings">Vé của tôi</Link></div></div><div className="content-container cine-footer-bottom">Cinebook · Đồ án đặt vé xem phim <span className="cine-credit">Bầu trời: ESO/S. Brunier, CC BY 4.0 — tài nguyên tham chiếu Medi-Cine.</span></div></footer>
    </div>
  );
}
