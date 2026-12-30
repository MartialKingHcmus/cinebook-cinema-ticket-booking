// @vitest-environment jsdom
import { StrictMode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { AppProviders } from '../../app/providers.jsx';
import { AuthRuntimeContext } from './auth-runtime-context.jsx';
import { googleOidcApi } from './google-oidc.api.js';
import { authApi } from './auth.api.js';
import {
  LoginPage,
  ChangePasswordPage,
  RegisterPage,
  VerifyEmailPage,
  ProfilePage,
} from './auth-pages.jsx';

it.each([
  [true, false, true, 'customer', true],
  [true, true, true, 'customer', false],
  [false, true, true, 'customer', false],
  [true, false, false, 'customer', false],
  [true, false, true, 'staff', false],
])(
  'profile password=%s linked=%s linking=%s role=%s shows link form=%s',
  async (hasPassword, googleLinked, linkingEnabled, role, showLink) => {
    const user = {
      fullName: 'Test User',
      email: 'user@example.test',
      roles: [role],
      status: 'ACTIVE',
      phone: null,
      hasPassword,
      googleLinked,
    };
    vi.spyOn(authApi, 'getMe').mockResolvedValue(user);
    const capabilities = vi
      .spyOn(googleOidcApi, 'getCapabilities')
      .mockResolvedValue({ enabled: true, linkingEnabled });
    const router = createMemoryRouter([{ path: '/profile', element: <ProfilePage /> }], {
      initialEntries: ['/profile'],
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AuthRuntimeContext.Provider
          value={{
            user,
            isAuthenticated: true,
            status: 'authenticated',
            accessToken: 'fixture',
            sessionScope: 'profile',
          }}
        >
          <RouterProvider router={router} />
        </AuthRuntimeContext.Provider>
      </QueryClientProvider>,
    );
    await screen.findByRole('button', { name: 'Lưu hồ sơ' });
    const heading = { name: 'Liên kết tài khoản Google' };
    if (showLink) await screen.findByRole('heading', heading);
    expect(Boolean(screen.queryByRole('heading', heading))).toBe(showLink);
    expect(Boolean(screen.queryByRole('link', { name: 'Đổi mật khẩu' }))).toBe(hasPassword);
    expect(Boolean(screen.queryByRole('heading', { name: 'Đã liên kết tài khoản Google' }))).toBe(
      googleLinked,
    );
    expect(Boolean(screen.queryByText(/chưa có mật khẩu riêng/))).toBe(!hasPassword);
    if (googleLinked) expect(capabilities).not.toHaveBeenCalled();
  },
);

it('does not redirect a superseded login', async () => {
  vi.spyOn(googleOidcApi, 'getCapabilities').mockResolvedValue({
    enabled: false,
    signupEnabled: false,
    linkingEnabled: false,
  });
  const login = vi.fn().mockResolvedValue(null);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const router = createMemoryRouter(
    [
      { path: '/login', element: <LoginPage /> },
      { path: '/', element: <p>Home</p> },
    ],
    { initialEntries: ['/login'] },
  );
  render(
    <QueryClientProvider client={queryClient}>
      <AuthRuntimeContext.Provider value={{ login }}>
        <RouterProvider router={router} />
      </AuthRuntimeContext.Provider>
    </QueryClientProvider>,
  );
  fireEvent.change(document.getElementById('login-email'), {
    target: { value: 'user@example.test' },
  });
  fireEvent.change(document.getElementById('login-password'), { target: { value: 'fixture' } });
  fireEvent.submit(document.querySelector('form'));
  await waitFor(() => expect(login).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.getByRole('button', { name: /^.*$/ }).disabled).toBe(false));
  expect(router.state.location.pathname).toBe('/login');
});

function response(status, data) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: new Headers({ 'Content-Type': 'application/json' }),
    text: async () => JSON.stringify({ data, meta: { requestId: 'req_verify_01' } }),
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.history.replaceState({}, '', '/');
});

it('removes a one-time verification token from the address bar before submitting it', async () => {
  window.history.replaceState(
    {},
    '',
    '/verify-email?token=0123456789abcdef0123456789abcdef&keep=1',
  );
  const fetchMock = vi.fn().mockResolvedValue(
    response(200, {
      userId: '0ba1d8ef-83e2-4b71-87b4-00cdd2e42bd4',
      status: 'ACTIVE',
      verifiedAt: '2026-12-25T12:00:00.000Z',
    }),
  );
  vi.stubGlobal('fetch', fetchMock);
  const router = createMemoryRouter([{ path: '/verify-email', element: <VerifyEmailPage /> }], {
    initialEntries: ['/verify-email?token=fixture'],
  });
  render(
    <StrictMode>
      <AppProviders initializeAuth={false}>
        <RouterProvider router={router} />
      </AppProviders>
    </StrictMode>,
  );

  await waitFor(() =>
    expect(screen.getByRole('status').textContent).toContain('Email đã được xác thực'),
  );
  expect(window.location.search).toBe('?keep=1');
  expect(window.location.href).not.toContain('0123456789abcdef0123456789abcdef');
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
    token: '0123456789abcdef0123456789abcdef',
  });
});

it.each([true, false])(
  'explains the next step after registration (email queued: %s)',
  async (queued) => {
    const fetchMock = vi.fn().mockResolvedValue(
      response(201, {
        userId: '0ba1d8ef-83e2-4b71-87b4-00cdd2e42bd4',
        email: 'khoa@example.test',
        status: 'PENDING_VERIFICATION',
        verificationEmailQueued: queued,
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const router = createMemoryRouter([{ path: '/register', element: <RegisterPage /> }], {
      initialEntries: ['/register'],
    });
    render(
      <AppProviders initializeAuth={false}>
        <RouterProvider router={router} />
      </AppProviders>,
    );

    fireEvent.change(screen.getByLabelText('Họ và tên'), { target: { value: 'Võ Minh Khoa' } });
    fireEvent.change(screen.getByLabelText('Email'), {
      target: { value: 'khoa@example.test' },
    });
    fireEvent.change(screen.getByLabelText('Mật khẩu'), {
      target: { value: 'A long password 123!' },
    });
    fireEvent.change(screen.getByLabelText('Nhập lại mật khẩu'), {
      target: { value: 'Mật khẩu không khớp' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Đăng ký' }));
    const mismatchAlert = await screen.findByText('Mật khẩu xác nhận không khớp.');
    expect(mismatchAlert).toBeTruthy();
    expect(mismatchAlert.className).toContain('font-bold');
    expect(mismatchAlert.className).toContain('text-destructive');
    expect(mismatchAlert.className).not.toContain('text-destructive-foreground');
    expect(fetchMock).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Nhập lại mật khẩu'), {
      target: { value: 'A long password 123!' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Đăng ký' }));

    expect((await screen.findByRole('status')).textContent).toContain(
      queued ? 'liên kết xác thực để kích hoạt tài khoản' : 'email xác thực chưa được xếp hàng',
    );
    expect(screen.getByText('Đăng ký thành công!')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Kiểm tra email' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Gửi lại email xác thực' }).getAttribute('href')).toBe(
      '/resend-verification',
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  },
);

it('passes the in-memory bearer to change-password once and expires the old session', async () => {
  const expireSession = vi.fn();
  const fetchMock = vi.fn().mockResolvedValue(response(200, {}));
  vi.stubGlobal('fetch', fetchMock);
  const router = createMemoryRouter([
    { path: '/', element: <ChangePasswordPage /> },
    { path: '/login', element: <p>Sign in again</p> },
  ]);
  render(
    <AuthRuntimeContext.Provider value={{ accessToken: 'test-only', expireSession }}>
      <RouterProvider router={router} />
    </AuthRuntimeContext.Provider>,
  );
  const currentPassword = 'Previous 123!',
    newPassword = 'Replacement 987!';
  for (const [id, value] of [
    ['current', currentPassword],
    ['new', newPassword],
    ['confirm', newPassword],
  ])
    fireEvent.change(document.getElementById('change-' + id), { target: { value } });
  fireEvent.click(screen.getByRole('button', { name: 'Đổi mật khẩu' }));
  await screen.findByText('Sign in again');
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, options] = fetchMock.mock.calls[0];
  expect(url).toMatch(/\/auth\/change-password$/);
  expect(options.method).toBe('POST');
  expect(new Headers(options.headers).get('Authorization')).toBe('Bearer test-only');
  expect(JSON.parse(options.body)).toEqual({ currentPassword, newPassword });
  expect(expireSession).toHaveBeenCalledTimes(1);
});

it('shows a logout-first message on LoginPage when bound cross-owner login returns 409 OIDC_RESTART_REQUIRED (P6B-F02)', async () => {
  vi.spyOn(googleOidcApi, 'getCapabilities').mockResolvedValue({
    enabled: false,
    signupEnabled: false,
    linkingEnabled: false,
  });
  const login = vi.fn().mockRejectedValue({
    status: 409,
    code: 'OIDC_RESTART_REQUIRED',
    message: 'Browser binding changed owner; retry sign-in',
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const router = createMemoryRouter(
    [
      { path: '/login', element: <LoginPage /> },
      { path: '/register', element: <p>reg</p> },
      { path: '/resend-verification', element: <p>resend</p> },
      { path: '/forgot-password', element: <p>forgot</p> },
    ],
    { initialEntries: ['/login'] },
  );
  render(
    <QueryClientProvider client={queryClient}>
      <AuthRuntimeContext.Provider value={{ login, status: 'anonymous', busy: false, error: null }}>
        <RouterProvider router={router} />
      </AuthRuntimeContext.Provider>
    </QueryClientProvider>,
  );
  fireEvent.change(document.getElementById('login-email'), { target: { value: 'b@example.test' } });
  fireEvent.change(document.getElementById('login-password'), { target: { value: 'Pass#123456' } });
  fireEvent.submit(document.querySelector('form'));
  await screen.findByText(/đăng xuất tài khoản hiện tại trước khi đăng nhập tài khoản mới/i);
  expect(login).toHaveBeenCalledTimes(1);
});

it('updates the 5-segment password strength meter for weak, medium, and strong passwords', async () => {
  const router = createMemoryRouter(
    [
      { path: '/register', element: <RegisterPage /> },
      { path: '/login', element: <p>login</p> },
    ],
    { initialEntries: ['/register'] },
  );
  render(
    <AuthRuntimeContext.Provider value={{}}>
      <RouterProvider router={router} />
    </AuthRuntimeContext.Provider>,
  );

  const meter = screen.getByRole('meter', { name: 'Độ mạnh mật khẩu' });
  const passwordInput = screen.getByLabelText('Mật khẩu');
  const activeCount = () => meter.querySelectorAll('[data-active="true"]').length;

  expect(meter.getAttribute('aria-valuenow')).toBe('0');
  expect(activeCount()).toBe(0);
  expect(screen.getByText('Chưa nhập')).toBeTruthy();

  fireEvent.change(passwordInput, { target: { value: '1234567' } });
  expect(meter.getAttribute('aria-valuenow')).toBe('1');
  expect(activeCount()).toBe(1);
  expect(screen.getByText('Yếu')).toBeTruthy();
  expect(screen.getByText('Tối thiểu 12 ký tự')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Đăng ký' }));
  expect(await screen.findByText('Mật khẩu phải có ít nhất 12 ký tự.')).toBeTruthy();
  expect(screen.queryByText('Tối thiểu 12 ký tự')).toBeNull();

  fireEvent.change(passwordInput, { target: { value: 'abcdefghijkl' } });
  expect(meter.getAttribute('aria-valuenow')).toBe('2');
  expect(activeCount()).toBe(3);
  expect(screen.getByText('Trung bình')).toBeTruthy();

  fireEvent.change(passwordInput, { target: { value: 'StrongPass123!@#' } });
  expect(meter.getAttribute('aria-valuenow')).toBe('3');
  expect(activeCount()).toBe(5);
  expect(screen.getByText('Mạnh')).toBeTruthy();
});
