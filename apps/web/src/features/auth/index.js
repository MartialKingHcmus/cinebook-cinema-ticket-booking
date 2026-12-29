import { RequireAuth } from './protected-route.jsx';

export const authCustomerRoutes = [
  {
    path: 'login',
    lazy: async () => ({ Component: (await import('./auth-pages.jsx')).LoginPage }),
  },
  {
    path: 'register',
    lazy: async () => ({ Component: (await import('./auth-pages.jsx')).RegisterPage }),
  },
  {
    path: 'auth/google/complete',
    lazy: async () => ({ Component: (await import('./google-oidc-pages.jsx')).GoogleCompletePage }),
  },
  {
    path: 'verify-email',
    lazy: async () => ({ Component: (await import('./auth-pages.jsx')).VerifyEmailPage }),
  },
  {
    path: 'resend-verification',
    lazy: async () => ({ Component: (await import('./auth-pages.jsx')).ResendVerificationPage }),
  },
  {
    path: 'forgot-password',
    action: async (args) => (await import('./auth-route-actions.js')).forgotPasswordAction(args),
    lazy: async () => ({ Component: (await import('./auth-pages.jsx')).ForgotPasswordPage }),
  },
  {
    path: 'reset-password',
    lazy: async () => ({ Component: (await import('./auth-pages.jsx')).ResetPasswordPage }),
  },
  {
    path: 'profile',
    handle: { readinessGroup: 'account-profile' },
    Component: RequireAuth,
    children: [
      {
        index: true,
        lazy: async () => ({ Component: (await import('./auth-pages.jsx')).ProfilePage }),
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
        lazy: async () => ({ Component: (await import('./auth-pages.jsx')).ChangePasswordPage }),
      },
    ],
  },
];

export { AdminUsersPage } from './admin-users-page.jsx';
export { authApi } from './auth.api.js';
export { authQueryKeys } from './auth-query-keys.js';
export { AuthRuntimeProvider } from './auth-provider.jsx';
export { useAuthRuntime } from './auth-runtime-context.jsx';
export { RequireAuth } from './protected-route.jsx';
