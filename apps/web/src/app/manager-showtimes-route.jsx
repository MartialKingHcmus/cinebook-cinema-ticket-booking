import { useAuth } from './auth-context.js';
import {
  listAdminCinemas,
  listAdminRooms,
  listManagerCinemas,
  listManagerRooms,
} from './manager-showtimes-providers.js';
import { ShowtimesManagerPage } from '../features/showtimes/ShowtimesManagerPage.jsx';

export function ManagerShowtimesRoute() {
  const auth = useAuth();
  const admin = auth.user?.roles?.includes('admin');
  return (
    <ShowtimesManagerPage
      accessToken={auth.accessToken}
      cacheScope={auth.sessionScope}
      listManagerCinemas={admin ? listAdminCinemas : listManagerCinemas}
      listManagerRooms={admin ? listAdminRooms : listManagerRooms}
    />
  );
}
