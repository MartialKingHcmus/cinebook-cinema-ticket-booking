import { expect, it } from 'vitest';
import { appRoutes, customerRoutes } from './route-config.jsx';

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
    '*',
  ]);

  const manager = rootChildren.find((route) => route.path === 'manager');
  const managerPages = manager.children[0].children.map((route) => route.path);
  expect(managerPages).toEqual(['showtimes', 'bookings', 'reports', '*']);
});
