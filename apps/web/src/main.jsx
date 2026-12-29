import { StrictMode } from 'react';
import { ThemeProvider } from './app/theme-provider.jsx';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router/dom';
import { AppProviders } from './app/providers.jsx';
import { router } from './app/router.jsx';
import './styles/index.css';
import './styles/tet.css';

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <ThemeProvider router={router}>
      <AppProviders>
        <RouterProvider router={router} />
      </AppProviders>
    </ThemeProvider>
  </StrictMode>,
);
