// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { authCustomerRoutes } from './index.js';
import { forgotPasswordAction } from './auth-route-actions.js';
import { authApi } from './auth.api.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
function request(body, signal) {
  return new Request('http://localhost/forgot-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    signal,
  });
}
it('normalizes email, forwards cancellation and returns no account information', async () => {
  const api = vi.spyOn(authApi, 'forgotPassword').mockResolvedValue({ private: true });
  const req = request('email=QA%40example.test');
  expect(await forgotPasswordAction({ request: req })).toEqual({ submitted: true });
  expect(api).toHaveBeenCalledExactlyOnceWith({ email: 'qa@example.test' }, { signal: req.signal });
});
it.each(['email=bad', 'email=a%40example.test&email=b%40example.test', ''])(
  'rejects invalid or ambiguous input before the API %s',
  async (body) => {
    const api = vi.spyOn(authApi, 'forgotPassword');
    expect(await forgotPasswordAction({ request: request(body) })).toEqual({
      error: expect.any(String),
    });
    expect(api).not.toHaveBeenCalled();
  },
);
it('rejects unsupported methods without submitting', async () => {
  await expect(
    forgotPasswordAction({ request: new Request('http://localhost') }),
  ).rejects.toMatchObject({ status: 405 });
});
it('sanitizes dependency errors and allows another submission', async () => {
  vi.spyOn(authApi, 'forgotPassword')
    .mockRejectedValueOnce({ status: 503, message: 'private-stack' })
    .mockResolvedValueOnce({});
  const first = await forgotPasswordAction({ request: request('email=a%40example.test') });
  expect(first.error).not.toContain('private-stack');
  expect(await forgotPasswordAction({ request: request('email=a%40example.test') })).toEqual({
    submitted: true,
  });
});
it('preserves aborted navigation rather than reporting success', async () => {
  const abort = new AbortController();
  const error = new DOMException('aborted', 'AbortError');
  vi.spyOn(authApi, 'forgotPassword').mockImplementation(async () => {
    abort.abort();
    throw error;
  });
  await expect(
    forgotPasswordAction({ request: request('email=a%40example.test', abort.signal) }),
  ).rejects.toBe(error);
});
it('submits via the Data Router, disables during pending and renders generic success', async () => {
  let finish;
  const api = vi.spyOn(authApi, 'forgotPassword').mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const router = createMemoryRouter(
    [
      {
        ...authCustomerRoutes.find((route) => route.path === 'forgot-password'),
        HydrateFallback: () => null,
      },
    ],
    { initialEntries: ['/forgot-password'] },
  );
  render(<RouterProvider router={router} />);
  fireEvent.change(await screen.findByLabelText('Email'), { target: { value: 'qa@example.test' } });
  fireEvent.click(screen.getByRole('button', { name: 'Gửi hướng dẫn' }));
  fireEvent.submit(screen.getByRole('button').form);
  await waitFor(() => expect(screen.getByRole('button').disabled).toBe(true));
  expect(api).toHaveBeenCalledTimes(1);
  finish({});
  await screen.findByRole('status');
  expect(screen.getByRole('status').textContent).toContain('Nếu yêu cầu hợp lệ');
});
it('keeps account-specific error codes private', async () => {
  const api = vi.spyOn(authApi, 'forgotPassword');
  const results = [];
  for (const code of ['RESOURCE_NOT_FOUND', 'EMAIL_ALREADY_REGISTERED']) {
    api.mockRejectedValueOnce({ status: 400, code });
    results.push(await forgotPasswordAction({ request: request('email=a%40example.test') }));
  }
  expect(results[0].error).toBeTruthy();
  expect(results[0]).toEqual(results[1]);
});
