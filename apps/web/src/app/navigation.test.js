import { expect, it } from 'vitest';
import { canOpen, navigationFor } from './navigation.js';

it('limits staff to lookup and check-in, including their detail pages', () => {
  const staff = navigationFor({ roles: ['customer', 'STAFF'] });
  expect(staff.home).toBe('/bookings');
  expect(staff.links.map(([path]) => path)).toEqual(['/bookings', '/staff/check-ins']);
  expect(canOpen(staff, '/bookings/CBK9F4K2M8')).toBe(true);
  expect(canOpen(staff, '/staff/showtimes/123/attendees')).toBe(true);
  for (const url of ['/', '/movies', '/account/bookings', '/manager/reports', '/checkout']) {
    expect(canOpen(staff, url)).toBe(false);
  }
});

it('uses manager tools for a manager with staff access', () => {
  const manager = navigationFor({ roles: ['staff', 'manager'] });
  expect(manager.home).toBe('/manager/reports');
  for (const path of ['/bookings', '/manager/showtimes', '/manager/bookings', '/staff/check-ins']) {
    expect(canOpen(manager, path)).toBe(true);
  }
  expect(canOpen(manager, '/admin/bookings')).toBe(false);
  expect(canOpen(manager, '/')).toBe(false);
});

it('separates admin tools from personal booking history', () => {
  const admin = navigationFor({ roles: ['staff', 'manager', 'admin'] });
  expect(admin.home).toBe('/');
  expect(admin.links.filter(([path]) => path === '/manager/reports')).toHaveLength(1);
  expect(canOpen(admin, '/account/bookings')).toBe(false);
  expect(canOpen(navigationFor({ roles: ['admin', 'customer'] }), '/account/bookings')).toBe(true);
  expect(navigationFor({ roles: ['customer'] }).home).toBe('/');
  expect(canOpen(navigationFor(null), '/tickets/123')).toBe(true);
});
