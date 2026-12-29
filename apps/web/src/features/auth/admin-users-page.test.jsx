// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

function mount(initialEntry = '/admin/users?q=manager%40example.test&status=ACTIVE') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter([{ path: '/admin/users', element: <AdminUsersPage /> }], {
    initialEntries: [initialEntry],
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

const { showModal, close } = HTMLDialogElement.prototype;

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
});

afterEach(() => {
  cleanup();
  if (showModal) HTMLDialogElement.prototype.showModal = showModal;
  else delete HTMLDialogElement.prototype.showModal;
  if (close) HTMLDialogElement.prototype.close = close;
  else delete HTMLDialogElement.prototype.close;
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

it('keeps the raw multiword name search in the URL while trimming only the API query', async () => {
  let requestedQuery;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url) => {
      const parsed = new URL(url);
      if (parsed.pathname.endsWith('/admin/users')) {
        requestedQuery = parsed.searchParams.get('q');
        return response(
          200,
          [
            {
              id: userId,
              email: 'an@example.test',
              fullName: 'Nguyễn Văn An',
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

  mount('/admin/users?q=%20Nguy%E1%BB%85n%20V%C4%83n%20An%20&page=2&status=ACTIVE');
  const input = screen.getByLabelText('Tìm email hoặc tên');
  expect(input.value).toBe(' Nguyễn Văn An ');
  expect(await screen.findByText('Nguyễn Văn An')).toBeTruthy();
  expect(requestedQuery).toBe('Nguyễn Văn An');
  fireEvent.change(input, { target: { value: 'Tran ' } });
  expect(input.value).toBe('Tran ');
  fireEvent.change(input, { target: { value: 'Tran Van ' } });
  await waitFor(() => expect(requestedQuery).toBe('Tran Van'));
  expect(input.value).toBe('Tran Van ');
});

it('confirms lock requests, handles retries, and keeps results scoped to the target user', async () => {
  const secondId = 'b0d0e1c2-2733-45ae-b87e-3aef75f1a572';
  const pendingStatus = Promise.withResolvers();
  const patchBodies = [];
  const fetchMock = vi.fn(async (url, init = {}) => {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith('/admin/users/' + userId + '/status') && init.method === 'PATCH') {
      patchBodies.push(JSON.parse(init.body));
      if (patchBodies.length === 1) {
        return new Response(
          JSON.stringify({
            error: { code: 'LOCK_CONFLICT', message: 'Thử khóa lại.', requestId: 'req_lock' },
          }),
          { status: 409, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return pendingStatus.promise;
    }
    if (parsed.pathname.endsWith('/admin/users'))
      return response(
        200,
        [
          {
            id: userId,
            email: 'first@example.test',
            fullName: 'First User',
            status: 'ACTIVE',
            roles: ['manager'],
          },
          {
            id: secondId,
            email: 'second@example.test',
            fullName: 'Second User',
            status: 'ACTIVE',
            roles: ['staff'],
          },
        ],
        { page: 1, pageSize: 20, totalItems: 2, totalPages: 1 },
      );
    if (parsed.pathname.endsWith('/clusters'))
      return response(200, { userId: parsed.pathname, items: [] });
    if (parsed.pathname.endsWith('/admin/users/' + userId))
      return response(200, {
        id: userId,
        email: 'first@example.test',
        fullName: 'First User',
        phone: null,
        status: 'ACTIVE',
        roles: ['manager'],
      });
    if (parsed.pathname.endsWith('/admin/users/' + secondId))
      return response(200, {
        id: secondId,
        email: 'second@example.test',
        fullName: 'Second User',
        phone: null,
        status: 'ACTIVE',
        roles: ['staff'],
      });
    throw new Error('Unexpected fixture URL: ' + parsed.pathname);
  });
  vi.stubGlobal('fetch', fetchMock);

  mount();
  await screen.findByText('First User');
  fireEvent.click(screen.getAllByRole('button', { name: 'Mở' })[0]);
  const trigger = await screen.findByRole('button', { name: 'Khóa tài khoản' });
  trigger.focus();
  fireEvent.click(trigger);
  const dialog = screen.getByRole('dialog', { name: 'Khóa tài khoản?' });
  expect(within(dialog).getByText('First User')).toBeTruthy();
  expect(patchBodies).toEqual([]);
  fireEvent.click(within(dialog).getByRole('button', { name: 'Hủy' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.activeElement).toBe(trigger);

  fireEvent.click(trigger);
  fireEvent(dialog, new Event('cancel', { cancelable: true }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(patchBodies).toEqual([]);

  fireEvent.click(trigger);
  const confirm = within(dialog).getByRole('button', { name: 'Khóa tài khoản' });
  fireEvent.click(confirm);
  expect((await within(dialog).findByRole('alert')).textContent).toBe('Thử khóa lại.');
  fireEvent.click(confirm);
  await waitFor(() => expect(patchBodies).toEqual([{ status: 'LOCKED' }, { status: 'LOCKED' }]));
  await waitFor(() => expect(confirm.disabled).toBe(true));
  expect(within(dialog).getByRole('button', { name: 'Hủy' }).disabled).toBe(true);
  fireEvent.click(confirm);
  expect(patchBodies).toHaveLength(2);

  fireEvent.click(screen.getAllByRole('button', { name: 'Mở' })[1]);
  await screen.findByText('second@example.test');
  pendingStatus.resolve(response(200, { id: userId, status: 'LOCKED' }));
  await waitFor(() => expect(screen.queryByText(/Đã cập nhật trạng thái/)).toBeNull());
  expect(screen.getAllByText('second@example.test').length).toBeGreaterThan(0);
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
