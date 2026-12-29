import { beforeEach, expect, it, vi } from 'vitest';
import { apiRequest } from '../lib/api-client.js';
import {
  listManagerCinemas,
  listManagerRooms,
  listScopedCinemas,
} from './manager-showtimes-providers.js';

vi.mock('../lib/api-client.js', () => ({ apiRequest: vi.fn() }));

beforeEach(() => vi.resetAllMocks());

const page = (data, number = 1, totalPages = 1) => ({
  data,
  meta: { page: number, totalPages },
});

it('returns every server-scoped cinema page including a cinema without a showtime', async () => {
  const cinema = { id: 'cinema-a', name: 'Rạp có lịch' };
  const noShowtime = { id: 'new-cinema', name: 'Rạp mới' };
  const signal = new AbortController().signal;
  apiRequest
    .mockResolvedValueOnce(page([cinema], 1, 2))
    .mockResolvedValueOnce(page([noShowtime], 2, 2));

  const session = { accessToken: 'session-A', signal, clusterIds: ['do-not-send'] };
  await expect(listManagerCinemas(session)).resolves.toEqual({ data: [cinema, noShowtime] });

  for (const page of [1, 2]) {
    expect(apiRequest).toHaveBeenNthCalledWith(page, '/manager/cinemas', {
      accessToken: 'session-A',
      cache: 'no-store',
      signal,
      query: { page, pageSize: 100, status: 'ACTIVE' },
    });
  }
});

it('loads room pages directly and leaves the permission decision to Core', async () => {
  const rooms = [{ id: 'room-a' }, { id: 'room-b' }];
  apiRequest
    .mockResolvedValueOnce(page([rooms[0]], 1, 2))
    .mockResolvedValueOnce(page([rooms[1]], 2, 2));
  await expect(listManagerRooms('cinema-id', { accessToken: 'admin-session' })).resolves.toEqual({
    data: rooms,
  });
  expect(
    apiRequest.mock.calls.map(([url, opts]) => [url, opts.accessToken, opts.query.page]),
  ).toEqual([
    ['/manager/cinemas/cinema-id/rooms', 'admin-session', 1],
    ['/manager/cinemas/cinema-id/rooms', 'admin-session', 2],
  ]);
});

it('requires an active session for both resources', async () => {
  await expect(listManagerCinemas()).rejects.toThrow('authenticated');
  await expect(listManagerRooms('cinema-id')).rejects.toThrow('authenticated');
  expect(apiRequest).not.toHaveBeenCalled();
});

it('never falls back after a Core denial, malformed page, or empty result', async () => {
  const denied = Object.assign(new Error('Not found'), { status: 404 });
  apiRequest
    .mockRejectedValueOnce(denied)
    .mockResolvedValueOnce(page([], 2))
    .mockResolvedValueOnce(page([], 1, 0));
  const session = { accessToken: 'session-A' };
  await expect(listManagerRooms('outside-scope', session)).rejects.toBe(denied);
  await expect(listScopedCinemas(session)).rejects.toThrow('Invalid scoped catalog page');
  await expect(listScopedCinemas(session)).resolves.toEqual({ data: [] });
  expect(apiRequest.mock.calls.map(([path]) => path)).toEqual([
    '/manager/cinemas/outside-scope/rooms',
    '/manager/cinemas',
    '/manager/cinemas',
  ]);
});
