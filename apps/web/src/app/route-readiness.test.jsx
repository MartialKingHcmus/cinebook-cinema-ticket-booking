// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createMemoryRouter, RouterProvider, matchRoutes } from 'react-router';
import { AuthRuntimeContext } from '../features/auth/auth-runtime-context.jsx';
import { RequireAuth } from '../features/auth/protected-route.jsx';
import { appRoutes } from './route-config.jsx';
import { applyRouteReadiness } from './route-readiness-routes.js';
import {
  isRouteGroupReady,
  readinessStatusAllows,
  ROUTE_GROUP_READINESS,
} from './route-readiness.js';

vi.mock('./route-readiness.js', async (original) => {
  const actual = await original();
  return { ...actual, isRouteGroupReady: vi.fn(actual.isRouteGroupReady) };
});

let actualReadiness;
beforeEach(async () => {
  actualReadiness = await vi.importActual('./route-readiness.js');
  isRouteGroupReady.mockImplementation(actualReadiness.isRouteGroupReady);
});
afterEach(cleanup);

it('does not import a locked feature lazy module, including inherited group metadata', async () => {
  const lazy = vi.fn(async () => ({ Component: () => null }));
  const [route] = applyRouteReadiness([
    { handle: { readinessGroup: 'unreviewed-route' }, children: [{ index: true, lazy }] },
  ]);
  await route.children[0].lazy();
  expect(lazy).not.toHaveBeenCalled();
});

it('resolves a ready lazy module without removing its parent Auth guard', async () => {
  isRouteGroupReady.mockImplementation((group) => group === 'staff-checkin');
  const lazy = vi.fn(async () => ({ Component: () => null }));
  const [route] = applyRouteReadiness([
    {
      Component: RequireAuth,
      handle: { readinessGroup: 'staff-checkin' },
      children: [{ index: true, lazy }],
    },
  ]);
  await route.children[0].lazy();
  expect(lazy).toHaveBeenCalledOnce();
  expect(route.Component).toBe(RequireAuth);
});

it('accepts all 17 reviewed groups after the final real-Auth Admin browser scenarios', () => {
  expect(Object.isFrozen(ROUTE_GROUP_READINESS)).toBe(true);
  const accepted = new Set([
    'account-profile',
    'account-security',
    'customer-bookings',
    'customer-booking-session',
    'admin-users',
    'admin-catalog',
    'admin-cinemas',
    'admin-rooms',
    'admin-pricing',
    'admin-showtimes',
    'admin-bookings',
    'admin-reports',
    'admin-combos',
    'manager-showtimes',
    'manager-bookings',
    'manager-reports',
    'staff-checkin',
  ]);
  for (const group of Object.keys(ROUTE_GROUP_READINESS)) {
    const status = accepted.has(group) ? 'accepted' : 'locked';
    expect(ROUTE_GROUP_READINESS[group]).toBe(status);
    expect(actualReadiness.isRouteGroupReady(group)).toBe(accepted.has(group));
  }
  for (const group of [undefined, 'unknown', 'constructor', '__proto__']) {
    expect(actualReadiness.isRouteGroupReady(group)).toBe(false);
  }
});

it.each([
  ['locked', 'qa', false],
  ['locked', 'production', false],
  ['qa-ready', 'qa', true],
  ['qa-ready', 'production', false],
  ['qa-ready', 'development', false],
  ['accepted', 'production', true],
  ['accepted', 'qa', true],
  [true, 'qa', false],
  ['unknown', 'qa', false],
])('readiness %s in mode %s evaluates to %s', (status, mode, expected) => {
  expect(readinessStatusAllows(status, mode)).toBe(expected);
});

function fixture({
  group = 'staff-checkin',
  roles = ['staff'],
  userRoles = ['staff'],
  status = 'authenticated',
  authenticated = true,
} = {}) {
  const feature = vi.fn(() => <p>Feature mounted</p>);
  const router = createMemoryRouter(
    [
      { path: '/login', Component: () => <p>Login required</p> },
      {
        Component: () => <RequireAuth roles={roles} />,
        children: [{ path: '/feature', handle: { readinessGroup: group }, Component: feature }],
      },
    ],
    { initialEntries: ['/feature'] },
  );
  render(
    <AuthRuntimeContext.Provider
      value={{
        status,
        isAuthenticated: authenticated,
        user: { roles: userRoles, clusterIds: ['A', 'B'] },
      }}
    >
      <RouterProvider router={router} />
    </AuthRuntimeContext.Provider>,
  );
  return feature;
}

it('does not mount an unreviewed group even for a logged-in matching role', async () => {
  const feature = fixture({ group: 'unreviewed-route', roles: ['admin'], userRoles: ['admin'] });
  await screen.findByText('Khu vực này đang khóa an toàn');
  expect(feature).not.toHaveBeenCalled();
});

it('allows an accepted group only through the existing session and role guard', async () => {
  isRouteGroupReady.mockImplementation((group) => group === 'staff-checkin');
  const feature = fixture();
  await screen.findByText('Feature mounted');
  expect(feature).toHaveBeenCalled();
  expect(isRouteGroupReady('manager-reports')).toBe(false);
});

it('does not unlock Staff when only the manager Reports group is ready', async () => {
  isRouteGroupReady.mockImplementation((group) => group === 'manager-reports');
  const feature = fixture();
  await screen.findByText('Khu vực này đang khóa an toàn');
  expect(feature).not.toHaveBeenCalled();
});

it('rejects the wrong role despite an open group and aggregate cluster IDs', async () => {
  isRouteGroupReady.mockReturnValue(true);
  const feature = fixture({ userRoles: ['manager'] });
  await screen.findByText('Không đủ quyền');
  expect(feature).not.toHaveBeenCalled();
});

it('redirects an anonymous session to login even for an open group', async () => {
  isRouteGroupReady.mockReturnValue(true);
  const feature = fixture({ authenticated: false, status: 'anonymous' });
  await screen.findByText('Login required');
  expect(feature).not.toHaveBeenCalled();
});

it('waits for initialization rather than mounting an open feature', async () => {
  isRouteGroupReady.mockReturnValue(true);
  const feature = fixture({ status: 'initializing', authenticated: false });
  await screen.findByText('Đang khôi phục phiên…');
  expect(feature).not.toHaveBeenCalled();
});

it.each([
  ['/admin/reports', 'admin-reports'],
  ['/manager/reports', 'manager-reports'],
  ['/admin/bookings', 'admin-bookings'],
  ['/manager/bookings', 'manager-bookings'],
  ['/staff/check-ins', 'staff-checkin'],
  ['/staff/showtimes/id/attendees', 'staff-checkin'],
  ['/profile', 'account-profile'],
  ['/change-password', 'account-security'],
  ['/account/bookings', 'customer-bookings'],
])('binds %s to its own readiness group %s', (url, group) => {
  const matches = matchRoutes(appRoutes, url);
  expect(
    matches.findLast((match) => match.route.handle?.readinessGroup).route.handle.readinessGroup,
  ).toBe(group);
});
