import { beforeEach, expect, it, vi } from 'vitest';
import { apiRequest } from '../lib/api-client.js';
import { loadReportsOverview } from './reports-route.jsx';

vi.mock('../lib/api-client.js', () => ({ apiRequest: vi.fn() }));

beforeEach(() => vi.resetAllMocks());

const filters = { from: '2026-12-01', to: '2026-12-31' };
const signal = new AbortController().signal;

it('loads the scoped overview through the shared API client and unwraps its canonical envelope', async () => {
  const report = {
    metadata: {
      coreReadAt: '2026-12-26T12:00:00.000Z',
      paymentConsistency: 'eventual',
      timeZone: 'Asia/Ho_Chi_Minh',
      revenueTime: 'occurredAt',
      attendanceTime: 'startAt',
    },
    totals: { revenueVnd: 90000, sold: 1, occupancyPercent: 50 },
    daily: [],
    byMovie: [],
    byCinema: [],
  };
  apiRequest.mockResolvedValue({ data: report });

  await expect(loadReportsOverview(filters, signal, 'memory-token')).resolves.toEqual(report);
  expect(apiRequest).toHaveBeenCalledExactlyOnceWith('/reports/overview', {
    accessToken: 'memory-token',
    query: filters,
    cache: 'no-store',
    signal,
  });
  expect(apiRequest.mock.calls[0][1].query).not.toHaveProperty('clusterId');
});

it('fails closed without a token and does not invoke the Core client', async () => {
  await expect(loadReportsOverview(filters, signal, null)).rejects.toThrow('authenticated session');
  expect(apiRequest).not.toHaveBeenCalled();
});

it('propagates a scoped 404 without trying another report or data source', async () => {
  const notFound = Object.assign(new Error('not found'), { status: 404 });
  apiRequest.mockRejectedValue(notFound);

  await expect(loadReportsOverview(filters, signal, 'memory-token')).rejects.toBe(notFound);
  expect(apiRequest).toHaveBeenCalledExactlyOnceWith('/reports/overview', {
    accessToken: 'memory-token',
    query: filters,
    cache: 'no-store',
    signal,
  });
});
