// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { AuthRuntimeContext } from './auth-runtime-context.jsx';
import { AdminUsersPage } from './admin-users-page.jsx';

const userId = 'a0d0e1c2-2733-45ae-b87e-3aef75f1a572';
const accessToken = 'admin-fixture-access-token';

function response(status, data, meta = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: new Headers({ 'Content-Type': 'application/json' }),
    text: async () => JSON.stringify({ data, meta: { requestId: 'req_admin_users_01', ...meta } }),
  };
}

function mount() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: '/admin/users', element: <AdminUsersPage /> }], {
    initialEntries: ['/admin/users?q=manager%40example.test&status=ACTIVE'],
  });
  render(
    <QueryClientProvider client={queryClient}>
      <AuthRuntimeContext.Provider
        value={{
          status: 'authenticated',
          isAuthenticated: true,
          user: { id: userId, roles: ['admin'] },
          accessToken,
          sessionScope: 'admin-fixture-session',
        }}
      >
        <RouterProvider router={router} />
      </AuthRuntimeContext.Provider>
    </QueryClientProvider>,
  );
  return { queryClient, router };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('loads URL-scoped admin users and opens details through the M07 contract', async () => {
  const requests = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url, init = {}) => {
      const parsed = new URL(url);
      requests.push({ url: parsed, init });
      if (parsed.pathname.endsWith('/admin/users/' + userId + '/clusters')) {
        return response(200, { userId, items: [] });
      }
      if (parsed.pathname.endsWith('/admin/users/' + userId)) {
        return response(200, {
          id: userId,
          email: 'manager@example.test',
          fullName: 'Người quản lý mẫu',
          phone: null,
          status: 'ACTIVE',
          roles: ['manager'],
        });
      }
      if (parsed.pathname.endsWith('/admin/users')) {
        return response(
          200,
          [
            {
              id: userId,
              email: 'manager@example.test',
              fullName: 'Người quản lý mẫu',
              status: 'ACTIVE',
              roles: ['manager'],
            },
          ],
          { page: 1, pageSize: 20, totalItems: 1, totalPages: 1 },
        );
      }
      throw new Error('Unexpected fixture URL: ' + parsed.pathname);
    }),
  );

  const { queryClient } = mount();
  expect(await screen.findByText('Người quản lý mẫu')).toBeTruthy();
  const listRequest = requests.find(({ url }) => url.pathname.endsWith('/admin/users'));
  expect(listRequest.url.searchParams.get('q')).toBe('manager@example.test');
  expect(listRequest.url.searchParams.get('status')).toBe('ACTIVE');
  expect(listRequest.init.headers.get('Authorization')).toBe('Bearer ' + accessToken);

  fireEvent.click(screen.getByRole('button', { name: 'Mở' }));
  expect(await screen.findByText('manager@example.test')).toBeTruthy();
  await waitFor(() => {
    expect(
      requests.some(({ url }) => url.pathname.endsWith('/admin/users/' + userId + '/clusters')),
    ).toBe(true);
  });
  queryClient.clear();
});

it('submits structured cluster assignment rows through the existing replace-set endpoint', async () => {
  const requests = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url, init = {}) => {
      const parsed = new URL(url);
      requests.push({ url: parsed, init });
      if (parsed.pathname.endsWith('/admin/users/' + userId + '/clusters')) {
        if (init.method === 'PUT') {
          return response(200, {
            userId,
            items: JSON.parse(init.body).assignments,
          });
        }
        return response(200, { userId, items: [] });
      }
      if (parsed.pathname.endsWith('/admin/users/' + userId)) {
        return response(200, {
          id: userId,
          email: 'manager@example.test',
          fullName: 'Người quản lý mẫu',
          phone: null,
          status: 'ACTIVE',
          roles: ['manager'],
        });
      }
      if (parsed.pathname.endsWith('/admin/users')) {
        return response(
          200,
          [
            {
              id: userId,
              email: 'manager@example.test',
              fullName: 'Người quản lý mẫu',
              status: 'ACTIVE',
              roles: ['manager'],
            },
          ],
          { page: 1, pageSize: 20, totalItems: 1, totalPages: 1 },
        );
      }
      throw new Error('Unexpected fixture URL: ' + parsed.pathname);
    }),
  );

  mount();
  await screen.findByText('Người quản lý mẫu');
  fireEvent.click(screen.getByRole('button', { name: 'Mở' }));
  await screen.findByRole('button', { name: 'Thêm cụm rạp' });
  fireEvent.click(screen.getByRole('button', { name: 'Thêm cụm rạp' }));
  expect(screen.getByLabelText('Mã cụm rạp (UUID)').getAttribute('aria-describedby')).toBe(
    'cluster-assignment-help',
  );
  fireEvent.change(screen.getByLabelText('Mã cụm rạp (UUID)'), {
    target: { value: 'c001d8ef-83e2-4b71-87b4-00cdd2e42bd4' },
  });
  fireEvent.change(screen.getByLabelText('Vai trò tại cụm'), {
    target: { value: 'manager' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Thay tập phân công' }));

  await waitFor(() =>
    expect(
      requests.some(
        ({ url, init }) =>
          url.pathname.endsWith('/admin/users/' + userId + '/clusters') && init.method === 'PUT',
      ),
    ).toBe(true),
  );
  const update = requests.find(
    ({ url, init }) =>
      url.pathname.endsWith('/admin/users/' + userId + '/clusters') && init.method === 'PUT',
  );
  expect(JSON.parse(update.init.body)).toEqual({
    assignments: [
      {
        clusterId: 'c001d8ef-83e2-4b71-87b4-00cdd2e42bd4',
        assignmentRole: 'manager',
        active: true,
      },
    ],
  });
  expect(screen.getByRole('status').textContent).toContain('Đã thay tập phân công cụm rạp');
});
