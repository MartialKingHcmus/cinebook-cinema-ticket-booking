// @vitest-environment jsdom
import { StrictMode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { AppProviders } from '../../app/providers.jsx';
import { RegisterPage, VerifyEmailPage } from './auth-pages.jsx';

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

it('explains the recovery path when registration did not queue verification email', async () => {
  const fetchMock = vi.fn().mockResolvedValue(
    response(201, {
      userId: '0ba1d8ef-83e2-4b71-87b4-00cdd2e42bd4',
      email: 'khoa@example.test',
      status: 'PENDING_VERIFICATION',
      verificationEmailQueued: false,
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
  fireEvent.click(screen.getByRole('button', { name: 'Đăng ký' }));

  expect((await screen.findByRole('status')).textContent).toContain(
    'email xác thực chưa được xếp hàng',
  );
  expect(screen.getByRole('link', { name: 'Gửi lại email xác thực' }).getAttribute('href')).toBe(
    '/resend-verification',
  );
  expect(fetchMock).toHaveBeenCalledTimes(1);
});
