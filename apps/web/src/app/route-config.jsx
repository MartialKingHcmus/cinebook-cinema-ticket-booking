import { RouteFrame } from './route-frame.jsx';
import { AppShell } from './shell.jsx';
import { RouteError } from '../components/route-error.jsx';
import { LoadingState } from '../components/async-state.jsx';
import { routes as paymentResultRoutes } from '../features/payment-result/index.js';
import { authCustomerRoutes, RequireAuth } from '../features/auth/index.js';
import { BackofficeShell } from './shell.jsx';
import { PublicBookingBoundary } from './feature-auth-adapters.jsx';
import { bookingLookupRoutes } from '../features/booking-lookup/index.js';
import { ticketsRoutes } from '../features/tickets/index.js';
import { movieRoutes, adminMovieRoutes } from '../features/movies/index.js';
import { showtimeRoutes, managerShowtimeRoutes } from '../features/showtimes/index.js';
import { adminBookingsRoutes } from '../features/admin-bookings/index.js';
import { bookingRoutes } from '../features/booking/index.js';
import { useAuthRuntime } from '../features/auth/auth-runtime-context.jsx';

function routesUnderParent(routes, parentPath) {
  const prefix = `${parentPath}/`;
  return routes
    .filter((route) => route.path.startsWith(prefix))
    .map((route) => ({ ...route, path: route.path.slice(prefix.length) }));
}

const guestBookingRoutes = [
  ...bookingLookupRoutes,
  ...ticketsRoutes.filter((route) => route.path === 'tickets/:ticketCode'),
].map(({ path, ...feature }) => ({
  path,
  Component: PublicBookingBoundary,
  children: [{ index: true, ...feature }],
}));

function RequireCustomer() {
  return <RequireAuth roles={['customer']} />;
}

const bookingHistoryRoute = {
  path: 'account/bookings',
  Component: RequireCustomer,
  children: ticketsRoutes
    .filter((route) => route.path === 'account/bookings')
    .map(({ path: _path, ...feature }) => ({ index: true, ...feature })),
};

const developerShowcaseRoutes = import.meta.env.DEV
  ? [
      {
        path: '__dev/shared-ui',
        lazy: async () => ({
          Component: (await import('../components/ui/showcase-page.jsx')).UIShowcasePage,
        }),
      },
    ]
  : [];

function InitialRouteFallback() {
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="content-container min-h-screen bg-background py-12 text-foreground"
    >
      <LoadingState label="Đang mở trang…" />
    </main>
  );
}

// Public feature routes are registered below; protected modules stay unmounted until Auth/RBAC and owner contracts are accepted.
export const customerRoutes = [
  { index: true, lazy: async () => ({ Component: (await import('../routes/home.jsx')).HomePage }) },
  ...movieRoutes,
  ...showtimeRoutes,
  ...paymentResultRoutes,
  {
    Component: PublicBookingBoundary,
    children: bookingRoutes,
  },
  ...guestBookingRoutes,
  bookingHistoryRoute,
  ...authCustomerRoutes,
  ...developerShowcaseRoutes,
  {
    path: '*',
    lazy: async () => ({ Component: (await import('../routes/not-found.jsx')).NotFoundPage }),
  },
];

const backofficeBoundary = (area) => ({
  path: area + '/*',
  lazy: async () => ({ Component: (await import('../routes/access-boundary.jsx')).AccessBoundary }),
  handle: { breadcrumb: 'Khu vực điều hành' },
});

function AdminUserShell() {
  return <BackofficeShell role="admin" />;
}

function RequireAdmin() {
  return <RequireAuth roles={['admin']} />;
}

function RequireManager() {
  return <RequireAuth roles={['manager', 'admin']} />;
}

function ManagerShell() {
  const auth = useAuthRuntime();
  const role = auth.user?.roles?.includes('manager') ? 'manager' : 'admin';
  return <BackofficeShell role={role} />;
}

const managerShowtimeAppRoutes = managerShowtimeRoutes.map((route) => ({
  ...route,
  handle: { breadcrumb: 'Suất chiếu' },
  lazy: async () => ({
    Component: (await import('./manager-showtimes-route.jsx')).ManagerShowtimesRoute,
  }),
}));

const managerBookingAppRoutes = routesUnderParent(adminBookingsRoutes, 'manager').map((route) => ({
  ...route,
  handle: { breadcrumb: 'Đặt chỗ' },
}));
const adminBookingAppRoutes = routesUnderParent(adminBookingsRoutes, 'admin').map((route) => ({
  ...route,
  handle: { breadcrumb: 'Đặt chỗ' },
}));
const adminMovieAppRoutes = adminMovieRoutes.map((route) => ({
  ...route,
  handle: { breadcrumb: route.path === 'movies' ? 'Phim' : 'Thể loại' },
  lazy: async () => {
    const adapters = await import('./catalog-route-adapters.jsx');
    return {
      Component: route.path === 'movies' ? adapters.AdminMoviesRoute : adapters.AdminGenresRoute,
    };
  },
}));

function reportsRoute() {
  return {
    path: 'reports',
    handle: { breadcrumb: 'Báo cáo' },
    lazy: async () => ({
      Component: (await import('./reports-route.jsx')).ReportsRoute,
    }),
  };
}

const adminUserRoute = {
  path: 'admin',
  Component: RequireAdmin,
  children: [
    {
      Component: AdminUserShell,
      children: [
        {
          path: 'users',
          handle: { breadcrumb: 'Người dùng' },
          lazy: async () => ({
            Component: (await import('../features/auth/admin-users-page.jsx')).AdminUsersPage,
          }),
        },
        ...adminMovieAppRoutes,
        ...managerShowtimeAppRoutes,
        ...adminBookingAppRoutes,
        reportsRoute(),
        {
          path: '*',
          lazy: async () => ({
            Component: (await import('../routes/access-boundary.jsx')).AccessBoundary,
          }),
        },
      ],
    },
  ],
};

const managerRoute = {
  path: 'manager',
  Component: RequireManager,
  children: [
    {
      Component: ManagerShell,
      children: [
        ...managerShowtimeAppRoutes,
        ...managerBookingAppRoutes,
        reportsRoute(),
        {
          path: '*',
          lazy: async () => ({
            Component: (await import('../routes/access-boundary.jsx')).AccessBoundary,
          }),
        },
      ],
    },
  ],
};

export const appRoutes = [
  {
    Component: RouteFrame,
    ErrorBoundary: RouteError,
    HydrateFallback: InitialRouteFallback,
    children: [
      { path: '/', Component: AppShell, children: customerRoutes },
      adminUserRoute,
      managerRoute,
      backofficeBoundary('staff'),
    ],
  },
];
