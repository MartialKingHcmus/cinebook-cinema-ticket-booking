import { createBrowserRouter } from 'react-router';
import { AppShell } from './shell.jsx';
import { HomePage } from '../routes/home.jsx';
import { RouteError } from '../components/route-error.jsx';

const developmentRoutes = import.meta.env.DEV
  ? [
      {
        path: '__dev/shared-ui',
        lazy: async () => ({
          Component: (await import('../components/ui/showcase-page.jsx')).UIShowcasePage,
        }),
      },
    ]
  : [];

// TV1 integrates route fragments exported by each feature's public entry.
export const router = createBrowserRouter([
  {
    path: '/',
    Component: AppShell,
    ErrorBoundary: RouteError,
    children: [{ index: true, Component: HomePage }, ...developmentRoutes],
  },
]);
