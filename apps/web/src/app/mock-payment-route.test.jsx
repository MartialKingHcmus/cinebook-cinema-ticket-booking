// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import { MockPaymentRoute } from './mock-payment-route.jsx';
import { parseMockPaymentEntry } from './mock-payment-entry.js';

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
it('keeps the route usable but makes zero network calls or payment actions before proxy approval', () => {
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  render(
    <MemoryRouter initialEntries={['/payment/mock?paymentId=' + id]}>
      <MockPaymentRoute />
    </MemoryRouter>,
  );
  expect(screen.getByText('Thanh toán thử nghiệm chưa khả dụng')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Tra cứu đặt chỗ' }).getAttribute('href')).toBe(
    '/bookings',
  );
  expect(screen.queryByRole('button')).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
});
