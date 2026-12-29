import { expect, it } from 'vitest';
import { appRoutes, customerRoutes } from './route-config.jsx';
import { matchRoutes } from 'react-router';
import { BookingLayout, SeatMapPage, CheckoutPage } from '../features/booking/index.js';
import { PublicBookingBoundary } from './feature-auth-adapters.jsx';

it('shares one guest-safe BookingLayout across SeatMap and Checkout without mounting protected routes', async () => {
  const seat = matchRoutes(appRoutes, '/showtimes/11111111-1111-4111-8111-111111111111/seats');
  const checkout = matchRoutes(appRoutes, '/checkout');
  const seatLayout = seat.find(({ route }) => route.Component === BookingLayout);
  const checkoutLayout = checkout.find(({ route }) => route.Component === BookingLayout);
  expect(seatLayout).toBeTruthy();
  expect(checkoutLayout.route).toBe(seatLayout.route);
  expect(seat.filter(({ route }) => route.Component === BookingLayout)).toHaveLength(1);
  expect(checkout.filter(({ route }) => route.Component === BookingLayout)).toHaveLength(1);
  expect(seat.some(({ route }) => route.Component === PublicBookingBoundary)).toBe(true);
  expect(checkout.some(({ route }) => route.Component === PublicBookingBoundary)).toBe(true);
  const seatRoute = seat.at(-1).route;
  const checkoutRoute = checkout.at(-1).route;
  expect(typeof seatRoute.lazy).toBe('function');
  expect(typeof checkoutRoute.lazy).toBe('function');
  expect((await seatRoute.lazy()).Component).toBe(SeatMapPage);
  expect((await checkoutRoute.lazy()).Component).toBe(CheckoutPage);
});

it('registers the shared UI showcase only in the development route table', () => {
  const customerRoutes = appRoutes[0].children.find((route) => route.path === '/').children;
  const showcase = customerRoutes.find((route) => route.path === '__dev/shared-ui');

  expect(import.meta.env.DEV).toBe(true);
  expect(showcase).toBeTruthy();
});

it('mounts TV3 public and protected feature fragments under the correct shell routes', () => {
  expect(customerRoutes.map((route) => (route.index ? 'index' : route.path))).toContain('movies');
  expect(customerRoutes.map((route) => (route.index ? 'index' : route.path))).toContain(
    'movies/:movieId',
  );
  expect(customerRoutes.map((route) => (route.index ? 'index' : route.path))).toContain(
    'showtimes',
  );

  const rootChildren = appRoutes[0].children;
  const admin = rootChildren.find((route) => route.path === 'admin');
  const adminPages = admin.children[0].children.map((route) => route.path);
  expect(adminPages).toEqual([
    'users',
    'movies',
    'genres',
    'showtimes',
    'bookings',
    'reports',
    'cinemas',
    'rooms',
    'pricing',
    'combos',
    '*',
  ]);

  const manager = rootChildren.find((route) => route.path === 'manager');
  const managerPages = manager.children[0].children.map((route) => route.path);
  expect(managerPages).toEqual(['showtimes', 'bookings', 'reports', '*']);
});
