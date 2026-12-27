import { BookingLayout } from './booking-context.jsx';
import { CheckoutPage } from './CheckoutPage.jsx';
import { SeatMapPage } from './SeatMapPage.jsx';

export { BookingLayout, BookingProvider } from './booking-context.jsx';
export { useBooking } from './booking-context.js';
export { CheckoutPage } from './CheckoutPage.jsx';
export { SeatMapPage } from './SeatMapPage.jsx';
export { SeatPovPreview } from './SeatPovPreview.jsx';
export { resolveSeatAvailabilityWsUrl, useSeatAvailabilitySocket } from './seat-availability-ws.js';
export {
  bookingQueryKeys,
  createBooking,
  createIdempotencyKey,
  createSeatHold,
  fetchActiveCombos,
  fetchShowtimeSeats,
  releaseSeatHold,
} from './booking.api.js';
export {
  MAX_COMBO_QUANTITY,
  MAX_SELECTED_SEATS,
  SEAT_MAP_POLL_INTERVAL_MS,
  SEAT_STATUS_LABELS,
  SEAT_TYPE_LABELS,
  buildPovSceneGeometry,
  computeComboSubtotal,
  computeSeatPovMetrics,
  computeSeatPovPreview,
  computeSeatSubtotal,
  formatCountdown,
  getBookingErrorMessage,
  groupSeatsByRow,
  isSeatSelectable,
  isValidUuid,
  reconcileSelectedSeatIds,
  resolveSafePaymentPath,
  toggleSeatSelection,
} from './booking.helpers.js';

export const bookingRoutes = [
  {
    Component: BookingLayout,
    children: [
      { path: 'showtimes/:showtimeId/seats', Component: SeatMapPage },
      { path: 'checkout', Component: CheckoutPage },
    ],
  },
];
