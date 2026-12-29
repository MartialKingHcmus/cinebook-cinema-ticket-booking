// @vitest-environment jsdom
import { useEffect } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  MemoryRouter,
  useLocation,
  Route,
  Routes,
  createMemoryRouter,
  RouterProvider,
} from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { AuthContext } from '../../app/auth-context.js';
import { apiRequest } from '../../lib/api-client.js';
import {
  BookingProvider,
  CheckoutPage,
  resolveSafePaymentPath,
  useBooking,
} from '../booking/index.js';
import { getSafePaymentContinuation } from '../booking-lookup/index.js';
import { paymentMockRoute, paymentResultRoute } from './index.js';
import { PaymentResult } from './payment-result.jsx';

vi.mock('../../lib/api-client.js', () => ({ apiRequest: vi.fn() }));

const PAYMENT_ID = '01937651-9100-7b3a-9d22-112233445566';
const HOLD_ID = '01937651-9100-7b3a-9d22-aaaaaaaaaaaa';
const SHOWTIME_ID = '01937651-9100-7b3a-9d22-bbbbbbbbbbbb';
const BOOKING_ID = '01937651-9100-7b3a-9d22-cccccccccccc';
const BOOKING_CODE = 'CBK9F4K2M8';

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
function Continuation() {
  const l = useLocation();
  return <output data-testid="handoff">{JSON.stringify([l.pathname + l.search, l.state])}</output>;
}
function createHold() {
  return {
    holdId: HOLD_ID,
    holdToken: 'hold-token-memory-only',
    showtimeId: SHOWTIME_ID,
    seatIds: ['01937651-9100-7b3a-9d22-dddddddddddd', '01937651-9100-7b3a-9d22-eeeeeeeeeeee'],
    seatsSnapshot: [
      { seatCode: 'J01', seatType: 'COUPLE', priceVnd: 120000 },
      { seatCode: 'J02', seatType: 'COUPLE', priceVnd: 120000 },
    ],
    seatTotalVnd: 240000,
    expiresAt: new Date(Date.now() + 420_000).toISOString(),
    showtime: {
      movieTitle: 'Mùa hè trên phố',
      cinemaName: 'Cinebook Quận 1',
      roomName: 'Phòng 03',
      startAt: '2026-12-27T13:00:00.000Z',
    },
  };
}

function SeedHold({ hold }) {
  const { dispatch } = useBooking();
  useEffect(() => {
    dispatch({ type: 'HOLD_CREATED', hold });
  }, [dispatch, hold]);
  return null;
}

function createBookingLookupPayload(overrides = {}) {
  return {
    data: {
      bookingCode: BOOKING_CODE,
      status: 'CONFIRMED',
      refundStatus: 'NONE',
      paymentUrl: null,
      showtime: {
        id: SHOWTIME_ID,
        movieTitle: 'Mùa hè trên phố',
        cinemaName: 'Cinebook Quận 1',
        roomName: 'Phòng 03',
        startAt: '2026-12-27T13:00:00.000Z',
        endAt: '2026-12-27T15:00:00.000Z',
      },
      contactMasked: {
        name: 'D*** G***',
        email: 'd***@example.test',
        phone: '***4567',
      },
      seats: [
        { seatCode: 'J01', seatType: 'COUPLE', priceVnd: 120000 },
        { seatCode: 'J02', seatType: 'COUPLE', priceVnd: 120000 },
      ],
      combos: [{ name: 'Combo Đôi', quantity: 1, unitPriceVnd: 55001 }],
      totalVnd: 295001,
      tickets: [
        { ticketCode: 'TK100001', seatCode: 'J01', status: 'VALID' },
        { ticketCode: 'TK100002', seatCode: 'J02', status: 'VALID' },
      ],
      canCancel: true,
      expiresAt: new Date(Date.now() + 420_000).toISOString(),
      confirmedAt: '2026-12-26T10:00:00.000Z',
      qrToken: 'must-not-render-qr-token',
      ...overrides,
    },
  };
}

it('completes CheckoutPage (#61) -> PaymentMock -> PaymentResult handoff cleanly', async () => {
  const expiresAt = new Date(Date.now() + 420_000).toISOString();
  const paymentUrl = `${window.location.origin}/payment/mock?paymentId=${PAYMENT_ID}`;

  apiRequest.mockImplementation(async (path, options = {}) => {
    if (path === '/bookings/payment-options') {
      return { data: { providers: ['MOCK'], defaultProvider: 'MOCK' } };
    }
    if (path.startsWith('/combos')) {
      return { data: [] };
    }
    if (path === '/bookings' && options.method === 'POST') {
      return {
        data: {
          bookingId: BOOKING_ID,
          bookingCode: BOOKING_CODE,
          status: 'PENDING_PAYMENT',
          showtimeId: SHOWTIME_ID,
          seats: [
            {
              seatId: '01937651-9100-7b3a-9d22-dddddddddddd',
              seatCode: 'J01',
              seatType: 'COUPLE',
              priceVnd: 120000,
            },
            {
              seatId: '01937651-9100-7b3a-9d22-eeeeeeeeeeee',
              seatCode: 'J02',
              seatType: 'COUPLE',
              priceVnd: 120000,
            },
          ],
          combos: [
            {
              comboId: '01937651-9100-7b3a-9d22-ffffffffffff',
              name: 'Combo Đôi',
              quantity: 1,
              unitPriceVnd: 55001,
            },
          ],
          subtotalVnd: 295001,
          totalVnd: 295001,
          expiresAt,
          payment: {
            paymentId: PAYMENT_ID,
            paymentUrl,
          },
        },
      };
    }
    if (path === `/bookings/${BOOKING_CODE}`) {
      return createBookingLookupPayload();
    }
    throw new Error(`Unexpected apiRequest: ${path}`);
  });

  const checkoutClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={checkoutClient}>
      <AuthContext.Provider value={{ accessToken: null }}>
        <BookingProvider>
          <SeedHold hold={createHold()} />
          <MemoryRouter initialEntries={['/checkout']}>
            <Routes>
              <Route path="/payment/mock" element={<Continuation />} />
              <Route path="/checkout" element={<CheckoutPage />} />
            </Routes>
          </MemoryRouter>
        </BookingProvider>
      </AuthContext.Provider>
    </QueryClientProvider>,
  );

  fireEvent.change(await screen.findByLabelText('Họ và tên'), {
    target: { value: 'Demo Guest' },
  });
  fireEvent.change(screen.getByLabelText('Email nhận vé QR'), {
    target: { value: 'demo@example.test' },
  });
  fireEvent.change(screen.getByLabelText('Số điện thoại'), {
    target: { value: '0901234567' },
  });
  fireEvent.click(await screen.findByRole('button', { name: 'Tạo đơn & Thanh toán' }));

  const handoffPath = resolveSafePaymentPath(paymentUrl, BOOKING_CODE);
  expect(handoffPath).toBe(`/payment/mock?paymentId=${PAYMENT_ID}`);
  const directHandoffPath = handoffPath + '&bookingCode=' + encodeURIComponent(BOOKING_CODE);
  expect(JSON.parse((await screen.findByTestId('handoff')).textContent)).toEqual([
    directHandoffPath,
    null,
  ]);

  cleanup();

  const { Component: PaymentMock } = await paymentMockRoute.lazy();
  const loadPayment = vi.fn().mockResolvedValue({
    paymentId: PAYMENT_ID,
    bookingReference: BOOKING_CODE,
    amountVnd: 295001,
    currency: 'VND',
    status: 'PENDING',
    expiresAt,
    description: `Cinebook booking ${BOOKING_CODE}`,
  });
  const submitOutcome = vi.fn().mockResolvedValue({ outcome: 'RECORDED' });
  const router = createMemoryRouter(
    [
      {
        path: paymentMockRoute.path,
        element: (
          <PaymentMock loadPayment={loadPayment} submitOutcome={submitOutcome} scopeKey="compat" />
        ),
      },
      paymentResultRoute,
    ],
    { initialEntries: [directHandoffPath] },
  );
  const paymentClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={paymentClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );

  fireEvent.click(await screen.findByRole('button', { name: 'Giả lập thanh toán thành công' }));

  expect(await screen.findByText('Đặt vé thành công')).toBeTruthy();
  expect(router.state.location.pathname + router.state.location.search).toBe(
    `/payment/result?bookingCode=${BOOKING_CODE}`,
  );
  expect(screen.getByText(/295\.001/)).toBeTruthy();
  expect(screen.getByText('J01, J02')).toBeTruthy();
  expect(screen.queryByText('d***@example.test')).toBeNull();
  expect(screen.queryByText('D*** G***')).toBeNull();
  expect(screen.queryByText('must-not-render-qr-token')).toBeNull();
  expect(submitOutcome).toHaveBeenCalledWith({ paymentId: PAYMENT_ID, status: 'SUCCEEDED' });
});

it('falls back safely to PaymentResult without continuation when paymentUrl is missing or foreign', async () => {
  const foreignUrl = `https://evil.example/payment/mock?paymentId=${PAYMENT_ID}`;
  expect(resolveSafePaymentPath(null, BOOKING_CODE)).toBe(
    `/payment/result?bookingCode=${BOOKING_CODE}`,
  );
  expect(resolveSafePaymentPath(foreignUrl, BOOKING_CODE)).toBe(
    `/payment/result?bookingCode=${BOOKING_CODE}`,
  );

  apiRequest.mockResolvedValue(
    createBookingLookupPayload({
      status: 'PENDING_PAYMENT',
      paymentUrl: foreignUrl,
      tickets: [],
      confirmedAt: null,
    }),
  );

  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={[`/payment/result?bookingCode=${BOOKING_CODE}`]}>
        <PaymentResult />
      </MemoryRouter>
    </QueryClientProvider>,
  );

  expect(await screen.findByText('Đang chờ thanh toán')).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Tiếp tục thanh toán' })).toBeNull();
});

it.each([
  'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html',
  'https://sandbox.vnpaytest.vn/paymentv2/vpcpay.html',
])('binds redirects for %s to the exact gateway and this booking return URL', async (gateway) => {
  const params = new URLSearchParams({
    vnp_ReturnUrl: window.location.origin + '/payment/result?bookingCode=' + BOOKING_CODE,
    vnp_TxnRef: 'a'.repeat(32),
    vnp_SecureHash: 'b'.repeat(128),
  });
  const url = gateway + '?' + params;
  for (const resolve of [resolveSafePaymentPath, getSafePaymentContinuation]) {
    expect(resolve(url, BOOKING_CODE)).toBe(url);
    for (const unsafe of [
      url.replace('vn/', 'vn.evil.example/'),
      url.replace(BOOKING_CODE, 'OTHER'),
      url + '&vnp_ReturnUrl=evil',
      url + '&vnp_returnurl=evil',
      url + '&vnp_securehash=' + 'c'.repeat(128),
      url + '&=1',
      url + '&bad=%ZZ',
      url + '&x=%0A',
      url + '&x=%00',
      url + '&x=%7f',
      url + '\n',
      url + ' ',
      ' ' + url,
      url + '&x=a\u0007b',
      url.replace('vnp_TxnRef=', 'vnp_Txn\tRef='),
      url.replace('vnp_ReturnUrl', 'vnp_%52eturnUrl'),
      url.replace('a'.repeat(32), 'invalid'),
      url + '#fragment',
      url.slice(0, -1),
    ]) {
      expect(resolve(unsafe, BOOKING_CODE)).not.toBe(unsafe);
    }
  }
  // A browser return claiming success cannot override a pending Core booking.
  apiRequest.mockResolvedValue(
    createBookingLookupPayload({
      status: 'PENDING_PAYMENT',
      paymentUrl: url,
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      tickets: [],
      confirmedAt: null,
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter
        initialEntries={[
          '/payment/result?bookingCode=' +
            BOOKING_CODE +
            '&vnp_ResponseCode=00&vnp_TransactionStatus=00',
        ]}
      >
        <PaymentResult />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  expect(
    (await screen.findByRole('link', { name: 'Tiếp tục thanh toán' })).getAttribute('href'),
  ).toBe(url);
});

it.each([
  'https://sandbox.vnpayment.vn/paymentv2/vpcpay.html',
  'https://sandbox.vnpaytest.vn/paymentv2/vpcpay.html',
])('does not render a malformed sandbox continuation for %s', async (gateway) => {
  const params = new URLSearchParams({
    vnp_ReturnUrl: window.location.origin + '/payment/result?bookingCode=' + BOOKING_CODE,
    vnp_TxnRef: 'a'.repeat(32),
    vnp_SecureHash: 'b'.repeat(128),
  });
  apiRequest.mockResolvedValue(
    createBookingLookupPayload({
      status: 'PENDING_PAYMENT',
      paymentUrl: gateway + '?' + params + '&x=%0A',
      tickets: [],
      confirmedAt: null,
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/payment/result?bookingCode=' + BOOKING_CODE]}>
        <PaymentResult />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  expect(await screen.findByText('Đang chờ thanh toán')).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Tiếp tục thanh toán' })).toBeNull();
});
it('aligns continuation URL validation between BookingLookup (#62) and PaymentResult', async () => {
  const canonicalUrl = `${window.location.origin}/payment/mock?paymentId=${PAYMENT_ID}`;
  const expectedPath = `/payment/mock?paymentId=${PAYMENT_ID}`;

  expect(getSafePaymentContinuation(canonicalUrl)).toBe(expectedPath);
  expect(resolveSafePaymentPath(canonicalUrl, BOOKING_CODE)).toBe(expectedPath);

  const rejectedUrls = [
    `javascript:alert(1)`,
    `https://other.example/payment/mock?paymentId=${PAYMENT_ID}`,
    `${window.location.origin.replace('://', '://user@')}/payment/mock?paymentId=${PAYMENT_ID}`,
    `${canonicalUrl}&paymentId=${PAYMENT_ID}`,
  ];

  for (const unsafeUrl of rejectedUrls) {
    expect(getSafePaymentContinuation(unsafeUrl)).toBeNull();
    expect(resolveSafePaymentPath(unsafeUrl, BOOKING_CODE)).toBe(
      `/payment/result?bookingCode=${BOOKING_CODE}`,
    );
  }

  // Note: TV4 helpers (#61/#62) strip extra fragment/query params and return the canonical path,
  // whereas TV5 PaymentResult requires exact canonical equality and hides the continuation link.
  const nonCanonicalUrls = [`${canonicalUrl}#fragment`, `${canonicalUrl}&next=/`];
  for (const nonCanonicalUrl of nonCanonicalUrls) {
    expect(getSafePaymentContinuation(nonCanonicalUrl)).toBe(expectedPath);
    expect(resolveSafePaymentPath(nonCanonicalUrl, BOOKING_CODE)).toBe(expectedPath);
  }

  apiRequest.mockResolvedValue(
    createBookingLookupPayload({
      status: 'PENDING_PAYMENT',
      paymentUrl: canonicalUrl,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      tickets: [],
      confirmedAt: null,
    }),
  );

  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter initialEntries={[`/payment/result?bookingCode=${BOOKING_CODE}`]}>
        <PaymentResult />
      </MemoryRouter>
    </QueryClientProvider>,
  );

  const continueLink = await screen.findByRole('link', { name: 'Tiếp tục thanh toán' });
  expect(continueLink.getAttribute('href')).toBe(
    expectedPath + '&bookingCode=' + encodeURIComponent(BOOKING_CODE),
  );
  expect(continueLink.getAttribute('referrerpolicy')).toBe('no-referrer');
});

it('never trusts forged status query params after PaymentMock submits FAILED', async () => {
  apiRequest.mockResolvedValue(
    createBookingLookupPayload({
      status: 'PAYMENT_FAILED',
      paymentUrl: null,
      tickets: [],
      confirmedAt: null,
    }),
  );

  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MemoryRouter
        initialEntries={[`/payment/result?status=CONFIRMED&bookingCode=${BOOKING_CODE}`]}
      >
        <PaymentResult />
      </MemoryRouter>
    </QueryClientProvider>,
  );

  expect(await screen.findByText('Thanh toán chưa thành công')).toBeTruthy();
  expect(screen.queryByText('Đặt vé thành công')).toBeNull();
});
