export { ManagerBookingsPage } from './ManagerBookingsPage.jsx';
export {
  ADMIN_CANCEL_REASON_OPTIONS,
  adminBookingsQueryKeys,
  adminCancelBooking,
  adminCancelSchema,
  fetchManagerBookingDetail,
  fetchManagerBookings,
  getAdminBookingsErrorMessage,
  getBookingStatusMeta,
  getRefundStatusMeta,
  hasAdminRole,
  isValidUuid,
  normalizeUtcIso,
  OPS_BOOKING_STATUS_OPTIONS,
  resolveAdminBookingsSessionId,
  shouldRefreshOnCancelError,
} from './admin-bookings.api.js';

export const adminBookingsRoutes = [
  {
    path: 'manager/bookings',
    lazy: async () => ({
      Component: (await import('./ManagerBookingsPage.jsx')).ManagerBookingsPage,
    }),
  },
  {
    path: 'admin/bookings',
    lazy: async () => ({
      Component: (await import('./ManagerBookingsPage.jsx')).ManagerBookingsPage,
    }),
  },
];
