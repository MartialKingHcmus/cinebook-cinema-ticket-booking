import { StrictMode } from 'react';
import { ThemeProvider } from './app/theme-provider.jsx';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router/dom';
import { AppProviders } from './app/providers.jsx';
import { createQueryClient } from './app/query-client.js';
import { homeMoviesQuery, isCompactHomeViewport } from './routes/home-queries.js';
import { router } from './app/router.jsx';
import './styles/index.css';
import './styles/tet.css';

const initialQueryClient = createQueryClient();
if (window.location.pathname === '/' && isCompactHomeViewport()) {
  // The homepage reads the same key when its lazy route mounts.
  void initialQueryClient.prefetchQuery(homeMoviesQuery('now_showing'));
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <ThemeProvider router={router}>
      <AppProviders initialQueryClient={initialQueryClient}>
        <RouterProvider router={router} />
      </AppProviders>
    </ThemeProvider>
  </StrictMode>,
);
