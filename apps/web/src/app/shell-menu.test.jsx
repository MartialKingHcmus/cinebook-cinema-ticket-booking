// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import '../../public/theme-bootstrap.js';
import { AuthRuntimeContext } from '../features/auth/auth-runtime-context.jsx';
import { ThemeProvider } from './theme-provider.jsx';
import { Shell } from './shell.jsx';

vi.mock('../routes/festival-scene.jsx', () => ({ FestivalScene: () => null }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each([
  ['guest', '/', ['Khám phá', 'Đặt vé', 'Tài khoản'], '/login'],
  ['customer', '/', ['Khám phá', 'Đặt vé', 'Tài khoản'], '/profile'],
  ['staff', '/bookings', ['Đặt vé', 'Vận hành', 'Tài khoản'], '/staff/check-ins'],
  ['manager', '/manager/reports', ['Đặt vé', 'Vận hành', 'Tài khoản'], '/manager/showtimes'],
  ['admin', '/', ['Khám phá', 'Đặt vé', 'Vận hành', 'Tài khoản'], '/admin/users'],
])(
  'groups sidebar links for %s without repeating ticket lookup',
  (role, path, groups, expectedLink) => {
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    const user = role === 'guest' ? null : { roles: [role] };
    const router = createMemoryRouter([{ path: '*', element: <Shell /> }], {
      initialEntries: [path],
    });
    const { container } = render(
      <ThemeProvider router={router}>
        <AuthRuntimeContext.Provider value={{ user, isAuthenticated: !!user }}>
          <RouterProvider router={router} />
        </AuthRuntimeContext.Provider>
      </ThemeProvider>,
    );
    const sidebar = container.querySelector('aside.cine-sidebar');
    const nav = within(sidebar).getByRole('navigation', { name: 'Menu chính' });
    const labels = [...nav.querySelectorAll('p.cine-sidebar-section-title')];
    expect(labels.map((el) => el.textContent)).toEqual(groups);
    expect(within(nav).queryByRole('heading')).toBeNull();
    const urls = within(nav)
      .getAllByRole('link')
      .map((el) => el.getAttribute('href'));
    expect(new Set(urls).size).toBe(urls.length);
    expect(urls).toContain('/bookings');
    expect(urls).toContain(expectedLink);
    expect(urls.includes('/staff/check-ins')).toBe(
      role === 'staff' || role === 'manager' || role === 'admin',
    );
    expect(urls.includes('/account/bookings')).toBe(role === 'customer');
    expect(!!container.querySelector('footer a[href="/account/bookings"]')).toBe(
      role === 'customer',
    );
    if (role === 'admin') {
      expect(urls).toContain('/admin/reports');
      expect(urls).toContain('/admin/showtimes');
      expect(urls.some((url) => url.startsWith('/manager/'))).toBe(false);
    }
    expect(nav.querySelector('[aria-current="page"]').getAttribute('href')).toBe(path);
    if (role === 'staff' || role === 'manager') {
      expect(urls).not.toContain('/profile');
      expect(urls).not.toContain('/account/bookings');
      expect(urls).not.toContain('/');
    }
  },
);
