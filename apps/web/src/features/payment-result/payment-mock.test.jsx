// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { paymentMockRoute, routes } from './index.js';
import { PaymentMock } from './payment-mock.jsx';

const VALID_PAYMENT_ID = '01937651-9100-7b3a-9d22-112233445566';

function ResultProbe() {
  const location = useLocation();
  return <div data-testid="result-destination">{location.pathname + location.search}</div>;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function createPayment(overrides = {}) {
  return {
    paymentId: VALID_PAYMENT_ID,
    bookingReference: 'CBK9F4K2M8',
    amountVnd: 295000,
    currency: 'VND',
    status: 'PENDING',
    expiresAt: new Date(Date.now() + 420_000).toISOString(),
    description: 'Thanh toan ve xem phim Cinebook CBK9F4K2M8',
    ...overrides,
  };
}

function renderMock({
  entry = `/payment/mock?paymentId=${VALID_PAYMENT_ID}`,
  loadPayment = vi.fn().mockResolvedValue(createPayment()),
  submitOutcome = vi.fn().mockResolvedValue({ outcome: 'RECORDED' }),
} = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route
            path="/payment/mock"
            element={<PaymentMock loadPayment={loadPayment} submitOutcome={submitOutcome} />}
          />
          <Route path="/payment/result" element={<ResultProbe />} />
          <Route path="/" element={<div data-testid="home-destination" />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { loadPayment, submitOutcome };
}

it('exports lazy payment/mock route while preserving payment/result at index 0', async () => {
  expect(routes[0].path).toBe('payment/result');
  expect(routes[1]).toBe(paymentMockRoute);
  expect(paymentMockRoute.path).toBe('payment/mock');
  expect((await paymentMockRoute.lazy()).Component).toBe(PaymentMock);
});

it.each([
  '/payment/mock',
  '/payment/mock?paymentId=not-a-uuid',
  `/payment/mock?paymentId=${VALID_PAYMENT_ID}&paymentId=${VALID_PAYMENT_ID}`,
])('shows empty state without loading payment for invalid URL %s', (entry) => {
  const loadPayment = vi.fn();
  renderMock({ entry, loadPayment });
  expect(screen.getByText('Thiếu mã giao dịch hợp lệ')).toBeTruthy();
  expect(loadPayment).not.toHaveBeenCalled();
});

it('displays server-provided payment details, demo disclosure, and hides extraneous fields', async () => {
  const loadPayment = vi
    .fn()
    .mockResolvedValue(createPayment({ providerSecret: 'hidden-secret-value' }));
  renderMock({ loadPayment });
  expect(screen.getByText('Đang tải thông tin giao dịch…')).toBeTruthy();
  expect(await screen.findByText('Xác nhận kết quả thanh toán giả lập')).toBeTruthy();
  expect(screen.getByText('CBK9F4K2M8')).toBeTruthy();
  expect(screen.getByText(/295\.000/)).toBeTruthy();
  expect(screen.getByText(/không thu thập thông tin thẻ thật/i)).toBeTruthy();
  expect(screen.queryByText('hidden-secret-value')).toBeNull();
  expect(loadPayment).toHaveBeenCalledWith(VALID_PAYMENT_ID, { signal: expect.any(AbortSignal) });
});

it('submits SUCCEEDED once, prevents synchronous double submit, and navigates to canonical payment result URL', async () => {
  let resolveSubmit;
  const submitOutcome = vi.fn().mockImplementation(
    () =>
      new Promise((resolve) => {
        resolveSubmit = resolve;
      }),
  );
  renderMock({ submitOutcome });

  const succeedButton = await screen.findByRole('button', {
    name: 'Giả lập thanh toán thành công',
  });
  const failButton = screen.getByRole('button', { name: 'Giả lập thanh toán thất bại' });

  fireEvent.click(succeedButton);
  fireEvent.click(succeedButton);
  fireEvent.click(failButton);

  await waitFor(() => {
    expect(submitOutcome).toHaveBeenCalledTimes(1);
    expect(succeedButton.disabled).toBe(true);
    expect(failButton.disabled).toBe(true);
  });
  expect(submitOutcome).toHaveBeenCalledWith({
    paymentId: VALID_PAYMENT_ID,
    status: 'SUCCEEDED',
  });

  await act(async () => {
    resolveSubmit({ outcome: 'RECORDED' });
  });
  const destination = await screen.findByTestId('result-destination');
  expect(destination.textContent).toBe('/payment/result?bookingCode=CBK9F4K2M8');
});

it('submits FAILED and navigates to result page on REPLAY without passing status query params', async () => {
  const submitOutcome = vi.fn().mockResolvedValue({ outcome: 'REPLAY' });
  renderMock({ submitOutcome });

  const failButton = await screen.findByRole('button', { name: 'Giả lập thanh toán thất bại' });
  fireEvent.click(failButton);

  await waitFor(() => {
    expect(submitOutcome).toHaveBeenCalledWith({
      paymentId: VALID_PAYMENT_ID,
      status: 'FAILED',
    });
  });
  const destination = await screen.findByTestId('result-destination');
  expect(destination.textContent).toBe('/payment/result?bookingCode=CBK9F4K2M8');
});

it('shows loading state only on the clicked FAILED button while disabling both actions', async () => {
  let resolveSubmit;
  const submitOutcome = vi.fn().mockImplementation(
    () =>
      new Promise((resolve) => {
        resolveSubmit = resolve;
      }),
  );
  renderMock({ submitOutcome });

  const succeedButton = await screen.findByRole('button', {
    name: 'Giả lập thanh toán thành công',
  });
  const failButton = screen.getByRole('button', { name: 'Giả lập thanh toán thất bại' });

  fireEvent.click(failButton);

  await waitFor(() => {
    expect(failButton.disabled).toBe(true);
    expect(failButton.getAttribute('aria-busy')).toBe('true');
    expect(failButton.textContent).toBe('Đang gửi kết quả…');
    expect(succeedButton.disabled).toBe(true);
    expect(succeedButton.getAttribute('aria-busy')).toBeNull();
    expect(succeedButton.textContent).toBe('Giả lập thanh toán thành công');
  });

  await act(async () => {
    resolveSubmit({ outcome: 'RECORDED' });
  });
  const destination = await screen.findByTestId('result-destination');
  expect(destination.textContent).toBe('/payment/result?bookingCode=CBK9F4K2M8');
});

it.each([
  ['EXPIRED', /đã hết hạn thanh toán/i],
  ['CONFLICT', /đã có kết quả trước đó/i],
])('locks actions on server %s even before local expiry', async (outcome, message) => {
  const submitOutcome = vi.fn().mockResolvedValue({ outcome });
  renderMock({ submitOutcome });
  fireEvent.click(await screen.findByRole('button', { name: 'Giả lập thanh toán thành công' }));
  expect((await screen.findByRole('alert')).textContent).toMatch(message);
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.queryByTestId('result-destination')).toBeNull();
});

it('allows retry after rate limiting', async () => {
  const submitOutcome = vi.fn().mockRejectedValueOnce(Object.assign(new Error(), { status: 429 }));
  renderMock({ submitOutcome });
  const button = await screen.findByRole('button', { name: 'Giả lập thanh toán thành công' });
  fireEvent.click(button);
  expect(await screen.findByText(/quá nhiều yêu cầu/i)).toBeTruthy();
  expect(button.disabled).toBe(false);
});

it('locks payment actions automatically when the hold deadline elapses', async () => {
  vi.useFakeTimers();
  const baseNow = new Date('2026-12-25T10:00:00.000Z');
  vi.setSystemTime(baseNow);
  const loadPayment = vi.fn().mockResolvedValue(
    createPayment({
      expiresAt: new Date(baseNow.getTime() + 3000).toISOString(),
    }),
  );
  const submitOutcome = vi.fn();
  renderMock({ loadPayment, submitOutcome });

  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(screen.getByRole('button', { name: 'Giả lập thanh toán thành công' })).toBeTruthy();

  await act(async () => {
    await vi.advanceTimersByTimeAsync(3500);
  });

  expect(screen.getByText('Giao dịch đã hết hạn thanh toán')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Giả lập thanh toán thành công' })).toBeNull();
  const resultLink = screen.getByRole('link', { name: 'Xem kết quả đơn vé' });
  expect(resultLink.getAttribute('href')).toBe('/payment/result?bookingCode=CBK9F4K2M8');
  expect(submitOutcome).not.toHaveBeenCalled();
});

it.each([
  ['SUCCEEDED', 'Giao dịch đã được ghi nhận thành công'],
  ['FAILED', 'Giao dịch đã được ghi nhận thất bại'],
  ['REFUNDED', 'Giao dịch đã được hoàn tiền'],
])('disables simulator buttons for already finalized payment status %s', async (status, title) => {
  const loadPayment = vi.fn().mockResolvedValue(createPayment({ status }));
  renderMock({ loadPayment });
  expect(await screen.findByText(title)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Giả lập thanh toán thành công' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Xem kết quả đơn vé' }).getAttribute('href')).toBe(
    '/payment/result?bookingCode=CBK9F4K2M8',
  );
});

it('handles 404 and mismatched payment ID errors with retry support', async () => {
  const loadPayment = vi
    .fn()
    .mockRejectedValueOnce(Object.assign(new Error('not found'), { status: 404 }))
    .mockResolvedValueOnce(createPayment({ paymentId: '01937651-9100-7b3a-9d22-999999999999' }));
  renderMock({ loadPayment });

  expect(await screen.findByText('Không tìm thấy giao dịch thanh toán.')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
  expect(await screen.findByText('Chưa thể tải thông tin giao dịch thanh toán.')).toBeTruthy();
  expect(loadPayment).toHaveBeenCalledTimes(2);
});

it('isolates in-flight submission and alerts when switching to a different paymentId', async () => {
  const secondPaymentId = '01937651-9100-7b3a-9d22-222222222222';
  let resolveFirstSubmit;
  const loadPayment = vi.fn().mockImplementation((id) =>
    Promise.resolve(
      createPayment({
        paymentId: id,
        bookingReference: id === VALID_PAYMENT_ID ? 'CBKFIRST01' : 'CBKSECOND2',
      }),
    ),
  );
  const submitOutcome = vi.fn().mockImplementation(
    () =>
      new Promise((resolve) => {
        resolveFirstSubmit = resolve;
      }),
  );
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/payment/mock?paymentId=${VALID_PAYMENT_ID}`]}>
        <Link to={`/payment/mock?paymentId=${secondPaymentId}`}>Switch payment</Link>
        <Routes>
          <Route
            path="/payment/mock"
            element={<PaymentMock loadPayment={loadPayment} submitOutcome={submitOutcome} />}
          />
          <Route path="/payment/result" element={<ResultProbe />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );

  expect(await screen.findByText('CBKFIRST01')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Giả lập thanh toán thành công' }));
  await waitFor(() => expect(submitOutcome).toHaveBeenCalledTimes(1));

  fireEvent.click(screen.getByRole('link', { name: 'Switch payment' }));
  expect(await screen.findByText('CBKSECOND2')).toBeTruthy();

  await act(async () => {
    resolveFirstSubmit({ outcome: 'RECORDED' });
  });
  expect(screen.queryByTestId('result-destination')).toBeNull();
  expect(screen.getByText('CBKSECOND2')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Giả lập thanh toán thành công' }).disabled).toBe(
    false,
  );
});

it('keeps the demo disabled without an authorized Core adapter', () => {
  const submitOutcome = vi.fn();
  renderMock({ loadPayment: null, submitOutcome });
  expect(screen.getByText('Thanh toán giả lập chưa được bật')).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
  expect(submitOutcome).not.toHaveBeenCalled();
});
