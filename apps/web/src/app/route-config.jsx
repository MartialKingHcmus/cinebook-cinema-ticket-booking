import { routeRoles } from './navigation.js';
import { applyRouteReadiness } from './route-readiness-routes.js';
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
import { staffCheckInRoutes } from '../features/staff-check-in/index.js';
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
  return <RequireAuth roles={routeRoles.history} />;
}

const bookingHistoryRoute = {
  path: 'account/bookings',
  handle: { readinessGroup: 'customer-bookings' },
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
  // TV5 exports both routes; TV1 supplies the sole Mock adapter boundary.
  ...paymentResultRoutes.filter((route) => route.path !== 'payment/mock'),
  {
    path: 'payment/mock',
    loader: async (args) => (await import('./mock-payment-loader.js')).mockPaymentLoader(args),
    lazy: async () => ({ Component: (await import('./mock-payment-route.jsx')).MockPaymentRoute }),
  },
  {
    Component: PublicBookingBoundary,
    children: bookingRoutes,
  },
  ...guestBookingRoutes,
  bookingHistoryRoute,
  {
    path: 'login',
    lazy: async () => ({ Component: (await import('../routes/login.jsx')).LoginPage }),
  },
  ...authCustomerRoutes.filter((route) => route.path !== 'login'),
  ...developerShowcaseRoutes,
  {
    path: '*',
    lazy: async () => ({ Component: (await import('../routes/not-found.jsx')).NotFoundPage }),
  },
];

function AdminUserShell() {
  return <BackofficeShell role="admin" />;
}

function RequireAdmin() {
  return <RequireAuth roles={routeRoles.admin} />;
}

function RequireManager() {
  return <RequireAuth roles={routeRoles.manager} />;
}

function RequireStaff() {
  return <RequireAuth roles={routeRoles.staff} />;
}

function StaffShell() {
  return <BackofficeShell role="staff" />;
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
  handle: { breadcrumb: 'Đặt chỗ', readinessGroup: 'manager-bookings' },
}));
const adminBookingAppRoutes = routesUnderParent(adminBookingsRoutes, 'admin').map((route) => ({
  ...route,
  handle: { breadcrumb: 'Đặt chỗ', readinessGroup: 'admin-bookings' },
}));
const adminMovieAppRoutes = adminMovieRoutes.map((route) => ({
  ...route,
  handle: {
    breadcrumb: route.path === 'movies' ? 'Phim' : 'Thể loại',
    readinessGroup: 'admin-catalog',
  },
  lazy: async () => {
    const adapters = await import('./catalog-route-adapters.jsx');
    return {
      Component: route.path === 'movies' ? adapters.AdminMoviesRoute : adapters.AdminGenresRoute,
    };
  },
}));

function reportsRoute(area) {
  return {
    path: 'reports',
    handle: { breadcrumb: 'Báo cáo', readinessGroup: area + '-reports' },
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
          handle: { breadcrumb: 'Người dùng', readinessGroup: 'admin-users' },
          lazy: async () => ({
            Component: (await import('../features/auth/admin-users-page.jsx')).AdminUsersPage,
          }),
        },
        ...adminMovieAppRoutes,
        ...managerShowtimeAppRoutes.map((route) => ({
          ...route,
          handle: { ...route.handle, readinessGroup: 'admin-showtimes' },
        })),
        ...adminBookingAppRoutes,
        reportsRoute('admin'),
        ...[
          ['cinemas', 'Rạp chiếu', 'AdminCinemasRoute'],
          ['rooms', 'Phòng chiếu và sơ đồ ghế', 'AdminRoomsRoute'],
          ['pricing', 'Giá vé', 'AdminPricingRoute'],
          ['combos', 'Combo', 'AdminCombosRoute'],
        ].map(([path, breadcrumb, component]) => ({
          path,
          handle: { breadcrumb, readinessGroup: 'admin-' + path },
          lazy: async () => ({
            Component: (await import('./tv2-admin-route-adapters.jsx'))[component],
          }),
        })),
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
        ...managerShowtimeAppRoutes.map((route) => ({
          ...route,
          handle: { ...route.handle, readinessGroup: 'manager-showtimes' },
        })),
        ...managerBookingAppRoutes,
        reportsRoute('manager'),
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

const staffRoute = {
  path: 'staff',
  Component: RequireStaff,
  children: [
    {
      Component: StaffShell,
      children: routesUnderParent(staffCheckInRoutes, 'staff').map((route) => ({
        ...route,
        handle: { breadcrumb: 'Soát vé', readinessGroup: 'staff-checkin' },
      })),
    },
  ],
};

export const appRoutes = applyRouteReadiness([
  {
    Component: RouteFrame,
    ErrorBoundary: RouteError,
    HydrateFallback: InitialRouteFallback,
    children: [
      { path: '/', Component: AppShell, children: customerRoutes },
      adminUserRoute,
      managerRoute,
      staffRoute,
    ],
  },
]);
