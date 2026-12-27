import { useAuth } from './auth-context.js';
import { listManagerCinemas, listManagerRooms } from './manager-showtimes-providers.js';
import { ShowtimesManagerPage } from '../features/showtimes/ShowtimesManagerPage.jsx';

export function ManagerShowtimesRoute() {
  const auth = useAuth();
  return (
    <ShowtimesManagerPage
      accessToken={auth.accessToken}
      cacheScope={auth.sessionScope}
      listManagerCinemas={listManagerCinemas}
      listManagerRooms={listManagerRooms}
    />
  );
}
