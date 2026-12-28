import { OpenAPIRegistry, OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi';
import { describe, expect, it, vi } from 'vitest';
import {
  computeShowtimeWindow,
  deriveBookability,
  hasScheduleOverlap,
  validateActiveCouplePairs,
  vietnamDateRangeToUtc,
} from './schedule-conflict.js';
import { MVP_BUFFER_MINUTES } from './showtimes.constants.js';
import {
  createShowtimeBodySchema,
  listCinemaShowtimesQuerySchema,
  listManagerShowtimesQuerySchema,
  listMovieShowtimesQuerySchema,
  listPublicShowtimesQuerySchema,
  patchShowtimeBodySchema,
  publishShowtimeBodySchema,
  registerManagerShowtimeOpenApi,
  registerPublicShowtimeOpenApi,
  showtimeIdParamsSchema,
} from './showtimes.schema.js';
import { createManagerShowtimesRouter } from './showtimes.routes.js';
import {
  createShowtimesService,
  toShowtimeAdminDto,
  toShowtimePublicDto,
} from './showtimes.service.js';

const MOVIE_ID = '10000000-0000-4000-8000-000000000001';
const CINEMA_ID = '30000000-0000-4000-8000-000000000001';
const ROOM_ID = '40000000-0000-4000-8000-000000000001';
const SHOWTIME_ID = '50000000-0000-4000-8000-000000000001';
const USER_ID = '60000000-0000-4000-8000-000000000001';

describe('showtimes schedule-conflict domain helpers', () => {
  it('computes endAt and occupiedUntilAt with 15-minute MVP buffer', () => {
    const win = computeShowtimeWindow('2029-06-15T19:00:00+07:00', 120);
    expect(win).toEqual({
      startAt: '2029-06-15T12:00:00.000Z',
      endAt: '2029-06-15T14:00:00.000Z',
      bufferMinutes: MVP_BUFFER_MINUTES,
      occupiedUntilAt: '2029-06-15T14:15:00.000Z',
    });
  });

  it('rejects invalid duration or negative buffer in computeShowtimeWindow', () => {
    expect(() => computeShowtimeWindow('2029-06-15T12:00:00Z', 0)).toThrow();
    expect(() => computeShowtimeWindow('2029-06-15T12:00:00Z', 120, -1)).toThrow();
    expect(() => computeShowtimeWindow('not-a-date', 120)).toThrow();
  });

  it('detects overlap including buffer and allows exact touching boundary', () => {
    const aStart = '2029-06-15T12:00:00.000Z';
    const aOccupied = '2029-06-15T14:15:00.000Z';

    // Overlapping inside movie window
    expect(
      hasScheduleOverlap(aStart, aOccupied, '2029-06-15T13:00:00.000Z', '2029-06-15T15:15:00.000Z'),
    ).toBe(true);
    // Overlapping inside 15-minute buffer window (14:05 < 14:15)
    expect(
      hasScheduleOverlap(aStart, aOccupied, '2029-06-15T14:05:00.000Z', '2029-06-15T16:20:00.000Z'),
    ).toBe(true);
    // Touching boundary at exact occupied_until_at is allowed ([start, occupied))
    expect(
      hasScheduleOverlap(aStart, aOccupied, '2029-06-15T14:15:00.000Z', '2029-06-15T16:30:00.000Z'),
    ).toBe(false);
    expect(
      hasScheduleOverlap(aStart, aOccupied, '2029-06-15T09:45:00.000Z', '2029-06-15T12:00:00.000Z'),
    ).toBe(false);
  });

  it('converts Vietnam calendar date and HH:mm time filters to UTC half-open bounds', () => {
    expect(vietnamDateRangeToUtc({})).toBeNull();

    // Full VN day 2029-06-15 covers 2029-06-14T17:00:00Z .. 2029-06-15T17:00:00Z
    expect(vietnamDateRangeToUtc({ date: '2029-06-15' })).toEqual({
      startFromUtc: '2029-06-14T17:00:00.000Z',
      startToUtc: '2029-06-15T17:00:00.000Z',
    });

    // 00:30 VN is 17:30Z on the previous UTC day
    expect(
      vietnamDateRangeToUtc({ date: '2029-06-15', timeFrom: '00:30', timeTo: '02:00' }),
    ).toEqual({
      startFromUtc: '2029-06-14T17:30:00.000Z',
      startToUtc: '2029-06-14T19:00:00.000Z',
    });

    // Evening VN window 18:00..23:30
    expect(
      vietnamDateRangeToUtc({ date: '2029-06-15', timeFrom: '18:00', timeTo: '23:30' }),
    ).toEqual({
      startFromUtc: '2029-06-15T11:00:00.000Z',
      startToUtc: '2029-06-15T16:30:00.000Z',
    });
  });

  it('derives bookability according to priority: catalog -> completed -> started -> not_on_sale -> bookable', () => {
    const base = {
      movieStatus: 'now_showing',
      showtimeStatus: 'on_sale',
      startAt: '2029-06-15T12:00:00.000Z',
      endAt: '2029-06-15T14:00:00.000Z',
      now: '2029-06-15T11:00:00.000Z',
    };

    expect(deriveBookability(base)).toEqual({ isBookable: true, unavailableReason: null });
    expect(deriveBookability({ ...base, movieStatus: 'hidden' })).toEqual({
      isBookable: false,
      unavailableReason: 'CATALOG_UNAVAILABLE',
    });
    expect(deriveBookability({ ...base, showtimeStatus: 'completed' })).toEqual({
      isBookable: false,
      unavailableReason: 'COMPLETED',
    });
    expect(deriveBookability({ ...base, now: '2029-06-15T14:00:00.000Z' })).toEqual({
      isBookable: false,
      unavailableReason: 'COMPLETED',
    });
    expect(deriveBookability({ ...base, showtimeStatus: 'started' })).toEqual({
      isBookable: false,
      unavailableReason: 'STARTED',
    });
    expect(deriveBookability({ ...base, now: '2029-06-15T12:00:00.000Z' })).toEqual({
      isBookable: false,
      unavailableReason: 'STARTED',
    });
    expect(deriveBookability({ ...base, showtimeStatus: 'draft' })).toEqual({
      isBookable: false,
      unavailableReason: 'NOT_ON_SALE',
    });
  });

  it('validates active COUPLE seats form complete pairs by seat_group_id', () => {
    expect(
      validateActiveCouplePairs([
        { seat_type_code: 'NORMAL', seat_group_id: null },
        { seat_type_code: 'COUPLE', seat_group_id: 'g1' },
        { seat_type_code: 'COUPLE', seat_group_id: 'g1' },
      ]),
    ).toBe(true);

    // Orphan couple seat (only 1 active in group)
    expect(validateActiveCouplePairs([{ seat_type_code: 'COUPLE', seat_group_id: 'g1' }])).toBe(
      false,
    );

    // Couple seat without group
    expect(validateActiveCouplePairs([{ seat_type_code: 'COUPLE', seat_group_id: null }])).toBe(
      false,
    );
  });
});

describe('showtimes Zod schemas & DTO allowlists', () => {
  it('applies defaults and validates public query filters strictly', () => {
    const parsed = listPublicShowtimesQuerySchema.parse({});
    expect(parsed).toEqual({
      status: 'on_sale',
      page: 1,
      pageSize: 20,
      sort: 'startAt',
      order: 'asc',
    });

    expect(listPublicShowtimesQuerySchema.safeParse({ pageSize: '101' }).success).toBe(false);
    expect(listPublicShowtimesQuerySchema.safeParse({ page: '0' }).success).toBe(false);
    expect(listPublicShowtimesQuerySchema.safeParse({ status: 'draft' }).success).toBe(false);
    expect(listPublicShowtimesQuerySchema.safeParse({ unknown: '1' }).success).toBe(false);
    expect(listPublicShowtimesQuerySchema.safeParse({ date: '2029-02-30' }).success).toBe(false);
    expect(listPublicShowtimesQuerySchema.safeParse({ timeFrom: '18:00' }).success).toBe(false);
    expect(
      listPublicShowtimesQuerySchema.safeParse({
        date: '2029-06-15',
        timeFrom: '20:00',
        timeTo: '20:00',
      }).success,
    ).toBe(false);
    expect(
      listPublicShowtimesQuerySchema.safeParse({
        date: '2029-06-15',
        timeFrom: '18:00',
        timeTo: '24:00',
      }).success,
    ).toBe(false);
  });

  it('forbids redundant movieId on OP-06 and cinemaId on OP-07', () => {
    expect(listMovieShowtimesQuerySchema.safeParse({ movieId: MOVIE_ID }).success).toBe(false);
    expect(listMovieShowtimesQuerySchema.safeParse({ cinemaId: CINEMA_ID }).success).toBe(true);

    expect(listCinemaShowtimesQuerySchema.safeParse({ cinemaId: CINEMA_ID }).success).toBe(false);
    expect(listCinemaShowtimesQuerySchema.safeParse({ movieId: MOVIE_ID }).success).toBe(true);
  });

  it('allows draft/all statuses and createdAt sort on manager list query', () => {
    const parsed = listManagerShowtimesQuerySchema.parse({
      status: 'draft',
      sort: 'createdAt',
      order: 'desc',
      roomId: ROOM_ID,
    });
    expect(parsed.status).toBe('draft');
    expect(parsed.sort).toBe('createdAt');
    expect(parsed.roomId).toBe(ROOM_ID);
    expect(listManagerShowtimesQuerySchema.safeParse({ sort: 'updatedAt' }).success).toBe(false);
  });

  it('validates create, patch, publish bodies and UUID params strictly', () => {
    expect(showtimeIdParamsSchema.safeParse({ showtimeId: 'not-a-uuid' }).success).toBe(false);
    expect(showtimeIdParamsSchema.safeParse({ showtimeId: SHOWTIME_ID }).success).toBe(true);

    expect(
      createShowtimeBodySchema.safeParse({
        movieId: MOVIE_ID,
        cinemaId: CINEMA_ID,
        roomId: ROOM_ID,
        format: '2D',
        startAt: '2029-06-15T19:00:00+07:00',
      }).success,
    ).toBe(true);

    // Missing timezone offset
    expect(
      createShowtimeBodySchema.safeParse({
        movieId: MOVIE_ID,
        cinemaId: CINEMA_ID,
        roomId: ROOM_ID,
        format: '2D',
        startAt: '2029-06-15T19:00:00',
      }).success,
    ).toBe(false);

    // Invalid calendar date
    expect(
      createShowtimeBodySchema.safeParse({
        movieId: MOVIE_ID,
        cinemaId: CINEMA_ID,
        roomId: ROOM_ID,
        format: '2D',
        startAt: '2029-02-30T19:00:00Z',
      }).success,
    ).toBe(false);

    // Empty PATCH rejected
    expect(patchShowtimeBodySchema.safeParse({}).success).toBe(false);
    expect(patchShowtimeBodySchema.safeParse({ format: 'IMAX' }).success).toBe(true);

    // Publish requires strict empty object
    expect(publishShowtimeBodySchema.safeParse({}).success).toBe(true);
    expect(publishShowtimeBodySchema.safeParse({ status: 'on_sale' }).success).toBe(false);
  });

  it('enforces explicit DTO field allowlists (public DTO hides internal operational fields)', () => {
    const row = {
      id: SHOWTIME_ID,
      movie_id: MOVIE_ID,
      cinema_id: CINEMA_ID,
      room_id: ROOM_ID,
      format: 'IMAX',
      start_at: new Date('2029-06-15T12:00:00.000Z'),
      end_at: new Date('2029-06-15T14:00:00.000Z'),
      buffer_minutes: 15,
      occupied_until_at: new Date('2029-06-15T14:15:00.000Z'),
      sellable_seat_count: 10,
      status: 'on_sale',
      movie_status: 'now_showing',
      movie_title: 'Dune',
      created_by: USER_ID,
      created_at: new Date('2029-06-01T00:00:00.000Z'),
      updated_at: new Date('2029-06-01T01:00:00.000Z'),
    };
    const now = new Date('2029-06-15T10:00:00.000Z');

    const publicDto = toShowtimePublicDto(row, now);
    expect(publicDto.movieTitle).toBe('Dune');
    expect(Object.keys(publicDto).sort()).toEqual([
      'cinemaId',
      'endAt',
      'format',
      'id',
      'isBookable',
      'movieId',
      'movieTitle',
      'roomId',
      'startAt',
      'status',
      'unavailableReason',
    ]);
    expect(publicDto).not.toHaveProperty('bufferMinutes');
    expect(publicDto).not.toHaveProperty('occupiedUntilAt');
    expect(publicDto).not.toHaveProperty('createdBy');
    expect(publicDto).not.toHaveProperty('sellableSeatCount');

    const adminDto = toShowtimeAdminDto(row, now);
    expect(adminDto.bufferMinutes).toBe(15);
    expect(adminDto.occupiedUntilAt).toBe('2029-06-15T14:15:00.000Z');
    expect(adminDto.createdBy).toBe(USER_ID);
    expect(adminDto).not.toHaveProperty('sellableSeatCount');
  });

  it('fails fast when createManagerShowtimesRouter is called without TV1 middlewares', () => {
    expect(() => createManagerShowtimesRouter({ database: {} })).toThrow(
      /authenticate and authorize/,
    );
  });

  it('generates OpenAPI 3.1 paths for all 4 public and 5 manager operations', () => {
    const registry = new OpenAPIRegistry();
    registerPublicShowtimeOpenApi(registry);
    registerManagerShowtimeOpenApi(registry);

    const doc = new OpenApiGeneratorV31(registry.definitions).generateDocument({
      openapi: '3.1.0',
      info: { title: 'Showtimes Contract Check', version: '0.1.0' },
    });

    expect(Object.keys(doc.paths)).toEqual(
      expect.arrayContaining([
        '/api/v1/showtimes',
        '/api/v1/movies/{movieId}/showtimes',
        '/api/v1/cinemas/{cinemaId}/showtimes',
        '/api/v1/showtimes/{showtimeId}',
        '/api/v1/manager/showtimes',
        '/api/v1/manager/showtimes/{showtimeId}',
        '/api/v1/manager/showtimes/{showtimeId}/publish',
      ]),
    );
    expect(doc.paths['/api/v1/showtimes'].get.security).toEqual([]);
    expect(doc.paths['/api/v1/manager/showtimes'].post.security).toEqual([{ bearerAuth: [] }]);
  });

  describe('publishShowtime F01 clock boundary & F02 capacity snapshot invariant', () => {
    const CLUSTER_ID = '20000000-0000-4000-8000-000000000001';
    const SEAT_TYPE_ID = '70000000-0000-4000-8000-000000000001';
    const ADMIN = { id: USER_ID, roles: ['admin'], clusterIds: [] };

    function createPublishHarness({
      serverNowSequence = [
        new Date('2029-06-15T11:59:59.000Z'),
        new Date('2029-06-15T11:59:59.100Z'),
        new Date('2029-06-15T11:59:59.200Z'),
        new Date('2029-06-15T11:59:59.300Z'),
      ],
      ruleSequence = [{ id: 'rule-1' }],
      sellableSeatCount = 2,
      guardedPublishResult,
    } = {}) {
      let nowIndex = 0;
      let ruleIndex = 0;
      const existingRow = {
        id: SHOWTIME_ID,
        movie_id: MOVIE_ID,
        cinema_id: CINEMA_ID,
        room_id: ROOM_ID,
        format: '2D',
        start_at: new Date('2029-06-15T12:00:00.000Z'),
        end_at: new Date('2029-06-15T14:00:00.000Z'),
        buffer_minutes: 15,
        occupied_until_at: new Date('2029-06-15T14:15:00.000Z'),
        sellable_seat_count: null,
        status: 'draft',
        created_by: USER_ID,
        created_at: new Date('2029-06-01T00:00:00.000Z'),
        updated_at: new Date('2029-06-01T00:00:00.000Z'),
      };
      const fakeDb = { transaction: async (fn) => fn({}) };
      const movieRow = {
        id: MOVIE_ID,
        status: 'now_showing',
        duration_minutes: 120,
      };
      const cinemaRow = {
        id: CINEMA_ID,
        cluster_id: CLUSTER_ID,
        cinema_status: 'ACTIVE',
        cluster_status: 'ACTIVE',
      };
      const roomRow = {
        id: ROOM_ID,
        cinema_id: CINEMA_ID,
        room_status: 'ACTIVE',
        supported_formats: ['2D'],
      };
      const fakeRepo = {
        findShowtimeScopeRow: vi.fn().mockResolvedValue({
          id: SHOWTIME_ID,
          movie_id: MOVIE_ID,
          cinema_id: CINEMA_ID,
          room_id: ROOM_ID,
          cluster_id: CLUSTER_ID,
        }),
        lockScheduleResources: vi.fn().mockResolvedValue({
          movies: [movieRow],
          cinemaIds: [CINEMA_ID],
          roomIds: [ROOM_ID],
        }),
        findCinemaWithCluster: vi.fn().mockResolvedValue(cinemaRow),
        findRoomWithCinema: vi.fn().mockResolvedValue(roomRow),
        lockShowtimeById: vi.fn().mockResolvedValue(existingRow),
        getServerNow: vi.fn().mockImplementation(async () => {
          const val = serverNowSequence[Math.min(nowIndex, serverNowSequence.length - 1)];
          nowIndex++;
          return val;
        }),
        findOverlappingShowtime: vi.fn().mockResolvedValue(null),
        listActiveRoomSeatsWithTypes: vi.fn().mockResolvedValue([
          { id: 'seat-1', seat_type_id: SEAT_TYPE_ID, seat_type_code: 'NORMAL', status: 'ACTIVE' },
          { id: 'seat-2', seat_type_id: SEAT_TYPE_ID, seat_type_code: 'NORMAL', status: 'ACTIVE' },
        ]),
        findEffectivePricingRule: vi.fn().mockImplementation(async () => {
          const val = ruleSequence[Math.min(ruleIndex, ruleSequence.length - 1)];
          ruleIndex++;
          return val;
        }),
        publishShowtimeIfSellable: vi
          .fn()
          .mockResolvedValue(
            guardedPublishResult === undefined
              ? { ...existingRow, status: 'on_sale', sellable_seat_count: sellableSeatCount }
              : guardedPublishResult,
          ),
      };
      const service = createShowtimesService({
        database: fakeDb,
        repository: fakeRepo,
        seatSetAdapter: {
          initializeShowtimeSeats: vi.fn().mockResolvedValue({ sellableSeatCount }),
        },
      });
      return { service, fakeRepo };
    }

    it('rejects positive sellableSeatCount that differs from eligible activeSeats.length (F02)', async () => {
      const { service, fakeRepo } = createPublishHarness({ sellableSeatCount: 1 });
      await expect(service.publishShowtime(ADMIN, SHOWTIME_ID)).rejects.toMatchObject({
        status: 409,
        code: 'SHOWTIME_NOT_SELLABLE',
      });
      expect(fakeRepo.publishShowtimeIfSellable).not.toHaveBeenCalled();

      const overCount = createPublishHarness({ sellableSeatCount: 3 });
      await expect(overCount.service.publishShowtime(ADMIN, SHOWTIME_ID)).rejects.toMatchObject({
        status: 409,
        code: 'SHOWTIME_NOT_SELLABLE',
      });
      expect(overCount.fakeRepo.publishShowtimeIfSellable).not.toHaveBeenCalled();
    });

    it('rejects publish when server clock crosses start_at during final pricing check or guarded update (F01)', async () => {
      const crossedDuringPricing = createPublishHarness({
        serverNowSequence: [
          new Date('2029-06-15T11:59:59.000Z'), // initial
          new Date('2029-06-15T11:59:59.500Z'), // before final pricing
          new Date('2029-06-15T12:00:00.000Z'), // after pricing FOR SHARE wait -> >= start_at
        ],
      });
      await expect(
        crossedDuringPricing.service.publishShowtime(ADMIN, SHOWTIME_ID),
      ).rejects.toMatchObject({
        status: 409,
        code: 'SHOWTIME_NOT_SELLABLE',
      });
      expect(crossedDuringPricing.fakeRepo.publishShowtimeIfSellable).not.toHaveBeenCalled();

      const guardedRejected = createPublishHarness({ guardedPublishResult: null });
      await expect(
        guardedRejected.service.publishShowtime(ADMIN, SHOWTIME_ID),
      ).rejects.toMatchObject({
        status: 409,
        code: 'SHOWTIME_NOT_SELLABLE',
      });
      expect(guardedRejected.fakeRepo.publishShowtimeIfSellable).toHaveBeenCalledTimes(1);
    });

    it('stabilizes when selected pricing rule changes once during lock wait, and rejects if unstable (F01)', async () => {
      const switchedOnce = createPublishHarness({
        ruleSequence: [
          { id: 'rule-old' }, // initial check
          { id: 'rule-old' }, // final check 1
          { id: 'rule-new' }, // final check 2 (selected rule changed)
          { id: 'rule-new' }, // final check 3 (stabilized)
        ],
      });
      const published = await switchedOnce.service.publishShowtime(ADMIN, SHOWTIME_ID);
      expect(published.status).toBe('on_sale');
      expect(switchedOnce.fakeRepo.publishShowtimeIfSellable).toHaveBeenCalledTimes(1);

      const neverStabilizes = createPublishHarness({
        ruleSequence: [{ id: 'rule-1' }, { id: 'rule-1' }, { id: 'rule-2' }, { id: 'rule-3' }],
      });
      await expect(
        neverStabilizes.service.publishShowtime(ADMIN, SHOWTIME_ID),
      ).rejects.toMatchObject({
        status: 409,
        code: 'SHOWTIME_NOT_SELLABLE',
      });
      expect(neverStabilizes.fakeRepo.publishShowtimeIfSellable).not.toHaveBeenCalled();
    });
  });
});
