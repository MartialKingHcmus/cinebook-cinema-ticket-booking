import { Link, Outlet } from 'react-router';

export function AppShell() {
  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="border-b border-border bg-surface">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-5">
          <Link className="text-xl font-bold tracking-tight text-primary" to="/">
            Cinebook
          </Link>
          <span className="text-sm text-muted">Nền tảng đặt vé xem phim</span>
        </div>
      </header>
      <main id="main-content" className="mx-auto max-w-6xl px-4 py-12">
        <Outlet />
      </main>
    </div>
  );
}
