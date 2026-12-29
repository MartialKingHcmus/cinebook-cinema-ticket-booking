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
  expect(manager.links.filter(([path]) => path === '/staff/check-ins')).toHaveLength(1);
  for (const path of ['/bookings', '/manager/showtimes', '/manager/bookings', '/staff/check-ins']) {
    expect(canOpen(manager, path)).toBe(true);
  }
  expect(canOpen(manager, '/admin/bookings')).toBe(false);
  expect(canOpen(manager, '/')).toBe(false);
});

it('prioritizes admin navigation and keeps a single check-in link for admin + manager', () => {
  const nav = navigationFor({ roles: ['admin', 'manager'] });
  expect(nav.home).toBe('/');
  expect(nav.workOnly).toBe(false);
  expect(nav.checkIn).toBe(true);
  expect(nav.links.filter(([path]) => path === '/staff/check-ins')).toHaveLength(1);
  expect(nav.links.some(([path]) => path.startsWith('/manager/'))).toBe(false);
  expect(canOpen(nav, '/staff/showtimes/123/attendees')).toBe(true);
});

it('separates admin tools from personal booking history', () => {
  const admin = navigationFor({ roles: ['staff', 'manager', 'admin'] });
  expect(admin.home).toBe('/');
  expect(admin.links.filter(([path]) => path === '/admin/reports')).toHaveLength(1);
  expect(canOpen(admin, '/account/bookings')).toBe(false);
  expect(canOpen(navigationFor({ roles: ['admin', 'customer'] }), '/account/bookings')).toBe(true);
  expect(navigationFor({ roles: ['customer'] }).home).toBe('/');
  expect(canOpen(navigationFor(null), '/tickets/123')).toBe(true);
});

it('keeps guest proof accessible without offering a private history', () => {
  const guest = navigationFor(null);
  expect(guest.history).toBe(false);
  expect(guest.links.flat()).not.toContain('/account/bookings');
  expect(canOpen(guest, '/tickets/proof')).toBe(true);
});
it.each(['admin', 'manager'])(
  'allows %s to access check-in and attendees without an extra staff role',
  (role) => {
    const nav = navigationFor({ roles: [role] });
    expect(nav.checkIn).toBe(true);
    expect(nav.links.filter(([path]) => path === '/staff/check-ins')).toHaveLength(1);
    expect(canOpen(nav, '/staff/showtimes/123/attendees')).toBe(true);
  },
);

it('keeps customer out of check-in and attendees routes', () => {
  const nav = navigationFor({ roles: ['customer'] });
  expect(nav.checkIn).toBe(false);
  expect(nav.links.flat()).not.toContain('/staff/check-ins');
  expect(canOpen(nav, '/staff/showtimes/123/attendees')).toBe(false);
  expect(navigationFor({ roles: ['customer', 'staff'] }).checkIn).toBe(true);
});
