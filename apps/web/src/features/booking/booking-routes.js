import { BookingLayout } from './booking-context.jsx';

export const bookingRoutes = [
  {
    Component: BookingLayout,
    children: [
      {
        path: 'showtimes/:showtimeId/seats',
        lazy: async () => ({ Component: (await import('./SeatMapPage.jsx')).SeatMapPage }),
      },
      {
        path: 'checkout',
        lazy: async () => ({ Component: (await import('./CheckoutPage.jsx')).CheckoutPage }),
      },
    ],
  },
];
