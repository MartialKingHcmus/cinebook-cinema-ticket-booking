import { createBrowserRouter, Link } from 'react-router';
import { AppShell } from './shell.jsx';
import { HomePage } from '../routes/home.jsx';
import { LoginPage } from '../routes/login.jsx';
import { RouteError } from '../components/route-error.jsx';
import { useAuth } from './auth-context.js';
import { movieRoutes } from '../features/movies/index.js';
import { showtimeRoutes } from '../features/showtimes/index.js';
import { bookingRoutes } from '../features/booking/index.js';
import { bookingLookupRoutes } from '../features/booking-lookup/index.js';
import { ticketsRoutes } from '../features/tickets/index.js';
import { routes as paymentRoutes } from '../features/payment-result/index.js';
import { adminBookingsRoutes } from '../features/admin-bookings/index.js';
import { staffCheckInRoutes } from '../features/staff-check-in/index.js';
import { reportsRoute } from '../features/reports/index.js';

function Protected({ Component, roles, props = {} }) {
  const auth = useAuth();
  if (!auth.accessToken) return <section className="py-16 text-center space-y-4"><h1 className="film-title text-3xl">Vui lòng đăng nhập</h1><Link className="cine-book-action inline-flex" to="/login">Đăng nhập</Link></section>;
  if (!auth.user?.roles?.some((role) => roles.includes(String(role).toLowerCase()))) return <section className="py-16 text-center space-y-4"><h1 className="film-title text-3xl">Bạn không có quyền truy cập</h1><Link className="cine-inline-link" to="/">Về trang chủ</Link></section>;
  return <Component {...props} accessToken={auth.accessToken} cacheScope={auth.cacheScope} />;
}

const protectedPage = (path, roles, load) => ({
  path,
  lazy: async () => {
    const Page = await load();
    return { Component: () => <Protected Component={Page} roles={roles} /> };
  },
});

const admin = ['admin'];
const management = ['admin', 'manager'];
const operations = [
  protectedPage('admin/movies', admin, async () => (await import('../features/movies/index.js')).MoviesAdminPage),
  protectedPage('admin/genres', admin, async () => (await import('../features/movies/index.js')).GenresAdminPage),
  protectedPage('admin/cinemas', admin, async () => (await import('../features/cinemas/index.js')).CinemasAdminPage),
  protectedPage('admin/rooms', admin, async () => (await import('../features/rooms/index.js')).RoomsAdminPage),
  protectedPage('admin/combos', admin, async () => (await import('../features/combos/index.js')).CombosAdminPage),
  protectedPage('admin/pricing', admin, async () => (await import('../features/pricing/index.js')).PricingAdminPage),
  protectedPage('manager/showtimes', management, async () => (await import('../features/showtimes/index.js')).ShowtimesManagerPage),
  ...adminBookingsRoutes.map((route) => protectedPage(route.path, route.path.startsWith('admin/') ? admin : management, async () => (await route.lazy()).Component)),
  ...staffCheckInRoutes.map((route) => protectedPage(route.path, ['admin', 'manager', 'staff'], async () => (await route.lazy()).Component)),
  protectedPage(reportsRoute.path, management, async () => (await reportsRoute.lazy()).Component),
];

const developmentRoutes = import.meta.env.DEV ? [{
  path: '__dev/shared-ui',
  lazy: async () => ({ Component: (await import('../components/ui/showcase-page.jsx')).UIShowcasePage }),
}] : [];

export const router = createBrowserRouter([{
  path: '/',
  Component: AppShell,
  ErrorBoundary: RouteError,
  children: [
    { index: true, Component: HomePage },
    { path: 'login', Component: LoginPage },
    ...movieRoutes,
    ...showtimeRoutes,
    ...bookingRoutes,
    ...bookingLookupRoutes,
    ...ticketsRoutes,
    ...paymentRoutes,
    ...operations,
    ...developmentRoutes,
  ],
}]);
