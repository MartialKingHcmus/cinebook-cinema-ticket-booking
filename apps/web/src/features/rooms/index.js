import { RoomsAdminPage } from './RoomsAdminPage.jsx';

export { RoomsAdminPage };
export const roomsAdminRoute = {
  path: '/admin/rooms',
  Component: RoomsAdminPage,
};
export * from './rooms.api.js';
