export { MyBookingsPage } from './MyBookingsPage.jsx';
export { TicketDetailPage } from './TicketDetailPage.jsx';
export {
  accessGuestTicket,
  bookingCodeSchema,
  BOOKING_SORT_OPTIONS,
  BOOKING_STATUS_OPTIONS,
  fetchCustomerBookings,
  fetchCustomerTicket,
  getBookingStatusMeta,
  getRefundStatusLabel,
  getSafePaymentContinuation,
  getTicketErrorMessage,
  getTicketStatusMeta,
  guestTicketAccessSchema,
  resolveTicketsSessionId,
  ticketCodeSchema,
  ticketsQueryKeys,
} from './tickets.api.js';

export const ticketsRoutes = [
  {
    path: 'account/bookings',
    lazy: async () => ({ Component: (await import('./MyBookingsPage.jsx')).MyBookingsPage }),
  },
  {
    path: 'tickets/:ticketCode',
    lazy: async () => ({ Component: (await import('./TicketDetailPage.jsx')).TicketDetailPage }),
  },
];
