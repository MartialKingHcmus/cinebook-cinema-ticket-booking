// @vitest-environment jsdom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import '../../public/theme-bootstrap.js';
import { ThemeControl, ThemeProvider } from './theme-provider.jsx';

const key = 'cinebook-theme';
const current = () => document.documentElement.dataset.theme;
const select = (value) =>
  fireEvent.change(screen.getByLabelText('Giao diện', { selector: 'select' }), {
    target: { value },
  });
function mount(path = '/') {
  const router = createMemoryRouter([{ path: '*', Component: ThemeControl }], {
    initialEntries: [path],
  });
  render(
    <StrictMode>
      <ThemeProvider>
        <RouterProvider router={router} />
      </ThemeProvider>
    </StrictMode>,
  );
  expect(document.documentElement.style.colorScheme).toBe(current());
  return router;
}
let media;
beforeEach(() => {
  media = Object.assign(new EventTarget(), { matches: true });
  vi.stubGlobal('matchMedia', () => media);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});
it.each([
  ['/', null, 'dark'],
  ['/administrator', null, 'dark'],
  ['/admin', 'invalid', 'dark'],
  ['/manager/reports', null, 'dark'],
  ['/staff/check-ins', null, 'dark'],
  ['/admin/bookings', null, 'dark'],
  ['/admin', 'dark', 'dark'],
  ['/manager/bookings', 'light', 'light'],
  ['/', 'light', 'light'],
  ['/', 'system', 'light'],
])('resolves %s / %s', (path, pref, expected) => {
  if (pref) localStorage.setItem(key, pref);
  mount(path);
  expect(current()).toBe(expected);
});
it('keeps the same theme across public and backoffice routes and resets to dark', async () => {
  const router = mount();
  await act(() => router.navigate('/admin/bookings'));
  expect(current()).toBe('dark');
  select('light');
  await act(() => router.navigate('/'));
  expect(current()).toBe('light');
  expect(localStorage.getItem(key)).toBe('light');
  select('');
  expect(current()).toBe('dark');
  expect(localStorage.getItem(key)).toBeNull();
});
it('tracks only system and cleans listeners in StrictMode', () => {
  const add = vi.spyOn(media, 'addEventListener'),
    remove = vi.spyOn(media, 'removeEventListener');
  const on = vi.spyOn(window, 'addEventListener'),
    off = vi.spyOn(window, 'removeEventListener');
  const count = (spy) => spy.mock.calls.filter(([type]) => type === 'storage').length;
  localStorage.setItem(key, 'system');
  mount('/admin');
  expect(count(on) - count(off)).toBe(1);
  expect(add.mock.calls.length - remove.mock.calls.length).toBe(1);
  media.matches = false;
  media.dispatchEvent(new Event('change'));
  expect(current()).toBe('dark');
  select('light');
  media.dispatchEvent(new Event('change'));
  expect(current()).toBe('light');
  expect(remove.mock.calls.length).toBe(add.mock.calls.length);
  cleanup();
  expect(count(on)).toBe(count(off));
});
it('uses dark if system preference is unavailable', () => {
  vi.stubGlobal('matchMedia', undefined);
  mount('/staff');
  select('system');
  expect(current()).toBe('dark');
});
it('handles other tabs, invalid values and clear without writing back', () => {
  mount();
  const sync = (key, newValue, storageArea = localStorage) =>
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key, newValue, storageArea }));
    });
  sync(key, 'light');
  expect(current()).toBe('light');
  sync('other', 'dark');
  sync(key, 'dark', sessionStorage);
  expect(current()).toBe('light');
  sync(key, 'corrupt');
  expect(current()).toBe('dark');
  sync(key, 'system');
  expect(current()).toBe('light');
  sync(null, null);
  expect(current()).toBe('dark');
  expect(localStorage.length).toBe(0);
});
it('keeps changes in memory when storage rejects reads, writes and reset', async () => {
  for (const method of ['getItem', 'setItem', 'removeItem'])
    vi.spyOn(Storage.prototype, method).mockImplementation(() => {
      throw Error('blocked');
    });
  const router = mount();
  expect(current()).toBe('dark');
  select('light');
  expect(current()).toBe('light');
  await act(() => router.navigate('/staff'));
  select('dark');
  expect(current()).toBe('dark');
  select('');
  expect(current()).toBe('dark');
});
