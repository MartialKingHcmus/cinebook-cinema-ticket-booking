import { PricingAdminPage } from './PricingAdminPage.jsx';

export { PricingAdminPage };
export const pricingAdminRoute = {
  path: '/admin/pricing',
  Component: PricingAdminPage,
};
export * from './pricing.api.js';
