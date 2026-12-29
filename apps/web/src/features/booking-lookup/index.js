import { BookingLookupPage } from './BookingLookupPage.jsx';

export { BookingLookupPage } from './BookingLookupPage.jsx';
export {
  bookingCodeSchema,
  bookingLookupQueryKeys,
  cancelBookingRequest,
  fetchPublicBooking,
  getSafePaymentContinuation,
} from './booking-lookup.api.js';

export const bookingLookupRoutes = [
  { path: 'bookings', Component: BookingLookupPage },
  { path: 'bookings/:bookingCode', Component: BookingLookupPage },
];
