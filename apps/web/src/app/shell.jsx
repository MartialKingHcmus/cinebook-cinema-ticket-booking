import { ThemeControl } from './theme-provider.jsx';
import { Link, Outlet } from 'react-router';

export function AppShell() {
  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="border-b border-border bg-surface">
        <div className="content-container flex flex-wrap items-center justify-between gap-3 py-5">
          <Link className="text-xl font-bold tracking-tight text-primary" to="/">
            Cinebook
          </Link>
          <span className="text-sm text-muted">Nền tảng đặt vé xem phim</span>
          <ThemeControl />
        </div>
      </header>
      <main id="main-content" className="content-container py-12">
        <Outlet />
      </main>
    </div>
  );
}
