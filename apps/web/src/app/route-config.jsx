import { routeRoles } from './navigation.js';
import { applyRouteReadiness } from './route-readiness-routes.js';
import { RouteFrame } from './route-frame.jsx';
import { AppShell, BackofficeShell } from './shell.jsx';
import { RouteError } from '../components/route-error.jsx';
import { LoadingState } from '../components/async-state.jsx';
import { routes as paymentResultRoutes } from '../features/payment-result/index.js';
import { RequireAuth } from '../features/auth/protected-route.jsx';
import { PublicBookingBoundary } from './feature-auth-adapters.jsx';
import { bookingRoutes } from '../features/booking/booking-routes.js';
import { useAuthRuntime } from '../features/auth/auth-runtime-context.jsx';

const lazyMovieRoutes = [
  {
    path: 'movies',
    lazy: async () => ({
      Component: (await import('../features/movies/MoviesCatalogPage.jsx')).MoviesCatalogPage,
    }),
  },
  {
    path: 'movies/:movieId',
    lazy: async () => ({
      Component: (await import('../features/movies/MovieDetailPage.jsx')).MovieDetailPage,
    }),
  },
];

const lazyShowtimeRoutes = [
  {
    path: 'showtimes',
    lazy: async () => ({
      Component: (await import('../features/showtimes/ShowtimesPage.jsx')).ShowtimesPage,
    }),
  },
];

const lazyBookingLookupRoutes = [
  {
    path: 'bookings',
    lazy: async () => ({
      Component: (await import('../features/booking-lookup/BookingLookupPage.jsx'))
        .BookingLookupPage,
    }),
  },
  {
    path: 'bookings/:bookingCode',
    lazy: async () => ({
      Component: (await import('../features/booking-lookup/BookingLookupPage.jsx'))
        .BookingLookupPage,
    }),
  },
];

const lazyGuestTicketRoute = {
  path: 'tickets/:ticketCode',
  lazy: async () => ({
    Component: (await import('../features/tickets/TicketDetailPage.jsx')).TicketDetailPage,
  }),
};

const lazyAuthCustomerRoutes = [
  {
    path: 'register',
    lazy: async () => ({
      Component: (await import('../features/auth/auth-pages.jsx')).RegisterPage,
    }),
  },
  {
    path: 'auth/google/complete',
    lazy: async () => ({
      Component: (await import('../features/auth/google-oidc-pages.jsx')).GoogleCompletePage,
    }),
  },
  {
    path: 'verify-email',
    lazy: async () => ({
      Component: (await import('../features/auth/auth-pages.jsx')).VerifyEmailPage,
    }),
  },
  {
    path: 'resend-verification',
    lazy: async () => ({
      Component: (await import('../features/auth/auth-pages.jsx')).ResendVerificationPage,
    }),
  },
  {
    path: 'forgot-password',
    action: async (args) =>
      (await import('../features/auth/auth-route-actions.js')).forgotPasswordAction(args),
    lazy: async () => ({
      Component: (await import('../features/auth/auth-pages.jsx')).ForgotPasswordPage,
    }),
  },
  {
    path: 'reset-password',
    lazy: async () => ({
      Component: (await import('../features/auth/auth-pages.jsx')).ResetPasswordPage,
    }),
  },
  {
    path: 'profile',
    handle: { readinessGroup: 'account-profile' },
    Component: RequireAuth,
    children: [
      {
        index: true,
        lazy: async () => ({
          Component: (await import('../features/auth/auth-pages.jsx')).ProfilePage,
        }),
      },
    ],
  },
  {
    path: 'change-password',
    handle: { readinessGroup: 'account-security' },
    Component: RequireAuth,
    children: [
      {
        index: true,
        lazy: async () => ({
          Component: (await import('../features/auth/auth-pages.jsx')).ChangePasswordPage,
        }),
      },
    ],
  },
];

const guestBookingRoutes = [...lazyBookingLookupRoutes, lazyGuestTicketRoute].map(
  ({ path, ...feature }) => ({
    path,
    Component: PublicBookingBoundary,
    children: [{ index: true, ...feature }],
  }),
);

function RequireCustomer() {
  return <RequireAuth roles={routeRoles.history} />;
}

const bookingHistoryRoute = {
  path: 'account/bookings',
  handle: { readinessGroup: 'customer-bookings' },
  Component: RequireCustomer,
  children: [
    {
      index: true,
      lazy: async () => ({
        Component: (await import('../features/tickets/MyBookingsPage.jsx')).MyBookingsPage,
      }),
    },
  ],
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
  ...lazyMovieRoutes,
  ...lazyShowtimeRoutes,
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
  ...lazyAuthCustomerRoutes,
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
  const auth = useAuthRuntime();
  const roles = (auth.user?.roles ?? []).map((role) => role.toLowerCase());
  const role = roles.includes('admin') ? 'admin' : roles.includes('manager') ? 'manager' : 'staff';
  return <BackofficeShell role={role} />;
}

function ManagerShell() {
  const auth = useAuthRuntime();
  const role = auth.user?.roles?.includes('manager') ? 'manager' : 'admin';
  return <BackofficeShell role={role} />;
}

const managerShowtimeAppRoutes = [
  {
    path: 'showtimes',
    handle: { breadcrumb: 'Suất chiếu' },
    lazy: async () => ({
      Component: (await import('./manager-showtimes-route.jsx')).ManagerShowtimesRoute,
    }),
  },
];

const managerBookingAppRoutes = [
  {
    path: 'bookings',
    handle: { breadcrumb: 'Đặt chỗ', readinessGroup: 'manager-bookings' },
    lazy: async () => ({
      Component: (await import('../features/admin-bookings/ManagerBookingsPage.jsx'))
        .ManagerBookingsPage,
    }),
  },
];

const adminBookingAppRoutes = [
  {
    path: 'bookings',
    handle: { breadcrumb: 'Đặt chỗ', readinessGroup: 'admin-bookings' },
    lazy: async () => ({
      Component: (await import('../features/admin-bookings/ManagerBookingsPage.jsx'))
        .ManagerBookingsPage,
    }),
  },
];

const adminMovieAppRoutes = [
  {
    path: 'movies',
    handle: { breadcrumb: 'Phim', readinessGroup: 'admin-catalog' },
    lazy: async () => ({
      Component: (await import('./catalog-route-adapters.jsx')).AdminMoviesRoute,
    }),
  },
  {
    path: 'genres',
    handle: { breadcrumb: 'Thể loại', readinessGroup: 'admin-catalog' },
    lazy: async () => ({
      Component: (await import('./catalog-route-adapters.jsx')).AdminGenresRoute,
    }),
  },
];

const staffCheckInAppRoutes = [
  {
    path: 'check-ins',
    handle: { breadcrumb: 'Soát vé', readinessGroup: 'staff-checkin' },
    lazy: async () => ({
      Component: (await import('../features/staff-check-in/StaffCheckInPage.jsx')).StaffCheckInPage,
    }),
  },
  {
    path: 'showtimes/:showtimeId/attendees',
    handle: { breadcrumb: 'Soát vé', readinessGroup: 'staff-checkin' },
    lazy: async () => ({
      Component: (await import('../features/staff-check-in/ShowtimeAttendeesPage.jsx'))
        .ShowtimeAttendeesPage,
    }),
  },
];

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
      children: staffCheckInAppRoutes,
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
