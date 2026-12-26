// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import { MockPaymentRoute } from './mock-payment-route.jsx';
import { paymentTransport, parseMockPaymentEntry } from './mock-payment-entry.js';
import { AuthContext } from './auth-context.js';

const id = '123e4567-e89b-42d3-a456-426614174000';
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it('accepts the canonical existing paymentId entry', () => {
  expect(parseMockPaymentEntry('?paymentId=' + id)).toEqual({ paymentId: id });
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
it('keeps the route usable but makes zero network calls or payment actions without booking continuation', () => {
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  render(
    <AuthContext.Provider value={{ sessionScope: null }}>
      <MemoryRouter initialEntries={['/payment/mock?paymentId=' + id]}>
        <MockPaymentRoute />
      </MemoryRouter>
    </AuthContext.Provider>,
  );
  expect(screen.getByText('Thanh toán giả lập chưa được bật')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Về trang chủ' }).getAttribute('href')).toBe('/');
  expect(screen.queryByRole('button')).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
});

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
