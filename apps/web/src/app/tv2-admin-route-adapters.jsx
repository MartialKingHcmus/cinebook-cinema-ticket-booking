import { useAuth } from './auth-context.js';
import { CinemasAdminPage } from '../features/cinemas/index.js';
import { RoomsAdminPage } from '../features/rooms/index.js';
import { PricingAdminPage } from '../features/pricing/index.js';
import { CombosAdminPage } from '../features/combos/index.js';

function SessionFeature({ Page }) {
  const auth = useAuth();
  return <Page key={auth.sessionScope ?? 'anonymous'} accessToken={auth.accessToken} />;
}
export function AdminCinemasRoute() {
  return <SessionFeature Page={CinemasAdminPage} />;
}
export function AdminRoomsRoute() {
  return <SessionFeature Page={RoomsAdminPage} />;
}
export function AdminPricingRoute() {
  return <SessionFeature Page={PricingAdminPage} />;
}
export function AdminCombosRoute() {
  return <SessionFeature Page={CombosAdminPage} />;
}
