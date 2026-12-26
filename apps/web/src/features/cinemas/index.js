import { CinemasAdminPage } from './CinemasAdminPage.jsx';

export { CinemasAdminPage };
export const cinemasAdminRoute = {
  path: '/admin/cinemas',
  Component: CinemasAdminPage,
};
export * from './cinemas.api.js';
