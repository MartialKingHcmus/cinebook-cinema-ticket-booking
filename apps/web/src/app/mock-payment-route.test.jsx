// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { waitFor, fireEvent, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { customerRoutes } from './route-config.jsx';
import { paymentTransport, parseMockPaymentEntry } from './mock-payment-entry.js';
import { AuthContext } from './auth-context.js';

import { mockPaymentLoader } from './mock-payment-loader.js';

const id = '123e4567-e89b-42d3-a456-426614174000';
function response(status, body) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: new Headers({ 'Content-Type': 'application/json' }),
    text: async () => JSON.stringify(body),
  };
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it('accepts the canonical existing paymentId entry', () => {
  expect(parseMockPaymentEntry('?paymentId=' + id)).toEqual({ paymentId: id });
});
it('parses a reload-safe booking/payment continuation without location state', () => {
  expect(parseMockPaymentEntry('?paymentId=' + id + '&bookingCode=CBK12345')).toEqual({
    paymentId: id,
    bookingCode: 'CBK12345',
  });
  expect(parseMockPaymentEntry('?paymentId=' + id + '&bookingCode=bad')).toBeNull();
  expect(
    parseMockPaymentEntry('?paymentId=' + id + '&bookingCode=CBK12345&bookingCode=CBK54321'),
  ).toBeNull();
});
it.each([
  '',
  '?paymentId=invalid',
  '?paymentId=' + id + '&paymentId=' + id,
  '?paymentId=' + id + '&demoGrant=untrusted',
  '?paymentId=' + id + '&serviceToken=untrusted',
])('rejects invalid or credential-bearing entry %s', (search) => {
  expect(parseMockPaymentEntry(search)).toBeNull();
});
function paymentRouter(entry) {
  return createMemoryRouter(
    [
      { ...customerRoutes.find((r) => r.path === 'payment/mock'), HydrateFallback: () => null },
      { path: '/payment/result', element: <p>Payment result</p> },
    ],
    { initialEntries: [entry] },
  );
}
it('supports legacy navigation with state and rejects invalid URL codes even with state', async () => {
  const entry = {
    pathname: '/payment/mock',
    search: '?paymentId=' + id,
    state: { bookingCode: 'CBK12345' },
  };
  const router = paymentRouter(entry);
  render(
    <AuthContext.Provider value={{ sessionScope: null }}>
      <RouterProvider router={router} />
    </AuthContext.Provider>,
  );
  expect(await screen.findByRole('textbox')).toBeTruthy();
  await router.navigate(entry.pathname + entry.search + '&bookingCode=bad', { state: entry.state });
  expect(router.state.loaderData).toEqual({ 0: { entry: null } });
  await screen.findByText(/Đường dẫn thanh toán không hợp lệ/);
  expect(screen.queryByRole('textbox')).toBeNull();
});
it('keeps the route usable but makes zero network calls or payment actions without booking continuation', async () => {
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  render(
    <AuthContext.Provider value={{ sessionScope: null }}>
      <RouterProvider router={paymentRouter('/payment/mock?paymentId=' + id)} />
    </AuthContext.Provider>,
  );
  expect(await screen.findByText('Thanh toán giả lập chưa được bật')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Về trang chủ' }).getAttribute('href')).toBe('/');
  expect(screen.queryByRole('button')).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
});

it.each([
  ['Customer', 'customer', true],
  ['Guest', null, false],
  ['Manager', 'manager', false],
  ['Staff', 'staff', false],
])(
  'supports direct/reloaded Mock Payment for %s without leaking non-customer access tokens',
  async (_label, role, usesCustomerToken) => {
    const accessToken = role ? `${role}-memory-token` : null;
    const auth = {
      accessToken,
      sessionScope: role ? `${role}-scope` : null,
      isAuthenticated: Boolean(role),
      authStatus: role ? 'authenticated' : 'anonymous',
      user: role ? { id: 'fixture-user', roles: [role] } : null,
    };
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
    });
    const expiry = new Date(Date.now() + 60_000).toISOString();
    const fetchMock = vi.fn(async (url, init = {}) => {
      const parsed = new URL(url);
      if (
        parsed.pathname.endsWith('/bookings/CBK12345') &&
        (!init.method || init.method === 'GET')
      ) {
        return response(200, {
          data: {
            bookingCode: 'CBK12345',
            totalVnd: 85000,
            status: 'PENDING_PAYMENT',
            expiresAt: expiry,
            paymentUrl: window.location.origin + '/payment/mock?paymentId=' + id,
          },
          meta: { requestId: 'req_payment_continuation' },
        });
      }
      if (parsed.pathname.endsWith('/bookings/CBK12345/mock-payment')) {
        return response(200, {
          data: {
            bookingCode: 'CBK12345',
            paymentId: id,
            bookingStatus: 'PENDING_PAYMENT',
            outcome: 'SUCCEEDED',
            alreadyRecorded: false,
          },
          meta: { requestId: 'req_payment_recorded' },
        });
      }
      throw new Error('Unexpected request: ' + parsed.pathname);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider value={auth}>
          <RouterProvider
            router={paymentRouter('/payment/mock?paymentId=' + id + '&bookingCode=CBK12345')}
          />
        </AuthContext.Provider>
      </QueryClientProvider>,
    );

    if (!usesCustomerToken) {
      const email = await screen.findByLabelText('Email đã dùng khi đặt vé');
      fireEvent.change(email, { target: { value: 'guest@example.test' } });
      fireEvent.click(screen.getByRole('button', { name: 'Tiếp tục' }));
    }
    const paymentButton = await screen.findByRole('button', {
      name: 'Giả lập thanh toán thành công',
    });
    fireEvent.click(paymentButton);
    await waitFor(() => expect(screen.getByText('Payment result')).toBeTruthy());

    const getRequest = fetchMock.mock.calls.find(
      ([url, init]) =>
        new URL(url).pathname.endsWith('/bookings/CBK12345') &&
        (!init.method || init.method === 'GET'),
    );
    const postRequest = fetchMock.mock.calls.find(([url]) =>
      new URL(url).pathname.endsWith('/bookings/CBK12345/mock-payment'),
    );
    expect(getRequest[1].headers.get('Authorization')).toBeNull();
    expect(postRequest[1].headers.get('Authorization')).toBe(
      usesCustomerToken ? `Bearer ${accessToken}` : null,
    );
    expect(JSON.parse(postRequest[1].body)).toEqual(
      usesCustomerToken
        ? { status: 'SUCCEEDED' }
        : { status: 'SUCCEEDED', email: 'guest@example.test' },
    );
  },
);

const code = 'CBK12345';
const details = {
  bookingCode: code,
  totalVnd: 85000,
  status: 'PENDING_PAYMENT',
  expiresAt: new Date(Date.now() + 600000).toISOString(),
  paymentUrl: window.location.origin + '/payment/mock?paymentId=' + id,
};
it.each([false, true])(
  'checks Core binding and authenticated receipt replay=%s',
  async (alreadyRecorded) => {
    const request = vi
      .fn()
      .mockResolvedValueOnce({ data: details })
      .mockResolvedValueOnce({
        data: {
          bookingCode: code,
          paymentId: id,
          bookingStatus: 'PENDING_PAYMENT',
          outcome: 'SUCCEEDED',
          alreadyRecorded,
        },
      });
    const t = paymentTransport({
      bookingCode: code,
      paymentId: id,
      accessToken: 'memory',
      request,
    });
    await t.loadPayment(id, {});
    expect(await t.submitOutcome({ paymentId: id, status: 'SUCCEEDED' })).toEqual({
      outcome: alreadyRecorded ? 'REPLAY' : 'RECORDED',
    });
    expect(request.mock.calls[1]).toEqual([
      '/bookings/' + code + '/mock-payment',
      { method: 'POST', cache: 'no-store', accessToken: 'memory', body: { status: 'SUCCEEDED' } },
    ]);
  },
);
it('rejects mismatched continuation before POST', async () => {
  const request = vi
    .fn()
    .mockResolvedValue({ data: { ...details, paymentUrl: details.paymentUrl + 'x' } });
  const t = paymentTransport({ bookingCode: code, paymentId: id, request });
  await expect(t.loadPayment(id, {})).rejects.toThrow();
  await expect(t.submitOutcome({ paymentId: id, status: 'FAILED' })).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(1);
});
it.each([
  ['PAYMENT_CONFLICT', 'CONFLICT'],
  ['BOOKING_EXPIRED', 'EXPIRED'],
  ['PAYMENT_EXPIRED', 'EXPIRED'],
])('sends only guest proof and maps %s', async (error, outcome) => {
  const request = vi
    .fn()
    .mockResolvedValueOnce({ data: details })
    .mockRejectedValueOnce({ status: 409, code: error });
  const t = paymentTransport({
    bookingCode: code,
    paymentId: id,
    email: 'guest@example.test',
    request,
  });
  await t.loadPayment(id, {});
  expect(await t.submitOutcome({ paymentId: id, status: 'FAILED' })).toEqual({ outcome });
  expect(request.mock.calls[1][1]).toEqual({
    method: 'POST',
    cache: 'no-store',
    body: { status: 'FAILED', email: 'guest@example.test' },
  });
});

it('uses a real loader on direct navigation and rejects credential-bearing payment URLs', async () => {
  const id = '123e4567-e89b-42d3-a456-426614174000';
  const router = createMemoryRouter(
    [{ path: '/payment/mock', loader: mockPaymentLoader, element: <p>Payment</p> }],
    {
      initialEntries: ['/payment/mock?paymentId=' + id],
    },
  );
  await waitFor(() => expect(router.state.initialized).toBe(true));
  expect(Object.values(router.state.loaderData)).toContainEqual({ entry: { paymentId: id } });
  await router.navigate('/payment/mock?paymentId=' + id + '&demoGrant=untrusted');
  expect(Object.values(router.state.loaderData)).toContainEqual({ entry: null });
  router.dispose();
});
