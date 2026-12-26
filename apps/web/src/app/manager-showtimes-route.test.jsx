import { beforeEach, expect, it, vi } from 'vitest';
import { listCinemas } from '../features/cinemas/cinemas.api.js';
import { listCinemaRooms } from '../features/rooms/rooms.api.js';
import { listManagerCinemas, listManagerRooms } from './manager-showtimes-providers.js';

vi.mock('../features/cinemas/cinemas.api.js', () => ({
  listCinemas: vi.fn(() => Promise.resolve({ data: [] })),
}));

vi.mock('../features/rooms/rooms.api.js', () => ({
  listCinemaRooms: vi.fn(() => Promise.resolve({ data: [] })),
}));

beforeEach(() => {
  vi.clearAllMocks();
});

it('uses authenticated Core cinema and room reads without sending frontend cluster scope', async () => {
  const session = { accessToken: 'session-token', clusterIds: ['must-not-be-sent'] };
  await listManagerCinemas(session);
  await listManagerRooms('cinema-id', session);

  expect(listCinemas).toHaveBeenCalledWith(
    { status: 'ACTIVE', page: 1, pageSize: 100 },
    'session-token',
  );
  expect(listCinemaRooms).toHaveBeenCalledWith(
    'cinema-id',
    { status: 'ACTIVE', page: 1, pageSize: 100 },
    'session-token',
  );
});

it('fails closed when a manager provider is invoked without an access token', () => {
  expect(() => listManagerCinemas({ clusterIds: ['untrusted'] })).toThrow(
    'An authenticated manager session is required.',
  );
  expect(() => listManagerRooms('cinema-id', {})).toThrow(
    'An authenticated manager session is required.',
  );
  expect(listCinemas).not.toHaveBeenCalled();
  expect(listCinemaRooms).not.toHaveBeenCalled();
});
