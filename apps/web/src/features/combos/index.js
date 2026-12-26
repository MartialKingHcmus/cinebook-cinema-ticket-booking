import { CombosAdminPage } from './CombosAdminPage.jsx';

export { CombosAdminPage };
export const combosAdminRoute = {
  path: '/admin/combos',
  Component: CombosAdminPage,
};
export * from './combos.api.js';
