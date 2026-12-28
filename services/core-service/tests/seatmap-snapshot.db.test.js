import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPricingRepository } from '../src/modules/pricing/pricing.repository.js';
import { createPricingService } from '../src/modules/pricing/pricing.service.js';
import {
  createPostgresSeatReservationStore,
  createSeatReservationsService,
  createTv2PricingProvider,
} from '../src/modules/seat-reservations/index.js';
import { openIsolatedTestDatabase } from './support/postgres-test-database.js';
import * as mC01 from '../src/db/migrations/202612140001_tv1_create_users_and_roles.js';
import * as mC02 from '../src/db/migrations/202612140002_tv1_create_user_roles_and_token_families.js';
import * as mC03 from '../src/db/migrations/202612140003_tv1_create_refresh_tokens.js';
import * as mC04 from '../src/db/migrations/202612140004_tv2_create_clusters_seat_types_combos.js';
import * as mC05 from '../src/db/migrations/202612140005_tv1_create_user_cluster_assignments.js';
import * as mC06 from '../src/db/migrations/202612140006_tv2_create_cinemas_and_combo_items.js';
import * as mC07 from '../src/db/migrations/202612140007_tv2_create_rooms_and_pricing_rules.js';
import * as mC08 from '../src/db/migrations/202612140008_tv2_create_seats.js';
import * as mC09 from '../src/db/migrations/202612140009_create_movies_and_genres.js';
import * as mC10 from '../src/db/migrations/202612140010_create_movie_genres.js';
import * as mC11 from '../src/db/migrations/202612140011_create_showtimes.js';
import * as mC12 from '../src/db/migrations/202612140012_tv4_create_enums_and_showtime_seats_holds.js';
import * as mC13 from '../src/db/migrations/202612140013_tv4_create_seat_hold_items_and_bookings.js';
import * as mC14 from '../src/db/migrations/202612140014_tv4_create_booking_lines_webhook_idempotency.js';
import * as mC15 from '../src/db/migrations/202612140015_tv4_create_tickets.js';
import * as mC16 from '../src/db/migrations/202612140016_tv4_create_booking_events_and_reverse_fks.js';

const MIGRATIONS = [
  mC01,
  mC02,
  mC03,
  mC04,
  mC05,
  mC06,
  mC07,
  mC08,
  mC09,
  mC10,
  mC11,
  mC12,
  mC13,
  mC14,
  mC15,
  mC16,
];

const HOLD_SECRET = 'pkg2b-v1b-snapshot-hold-secret-32chars';
const IP_PEPPER = 'pkg2b-v1b-snapshot-ip-pepper-32chars';

const IDS = {
  user: 'e1000001-0000-4000-8000-000000000001',
  user2: 'e1000001-0000-4000-8000-000000000002',
  clusterA: 'e1000002-0000-4000-8000-000000000001',
  clusterB: 'e1000002-0000-4000-8000-000000000002',
  cinemaA: 'e1000003-0000-4000-8000-000000000001',
  cinemaB: 'e1000003-0000-4000-8000-000000000002',
  roomA: 'e1000004-0000-4000-8000-000000000001',
  seatNormal: 'e1000005-0000-4000-8000-000000000001',
  seatVip: 'e1000005-0000-4000-8000-000000000002',
  seatCouple1: 'e1000005-0000-4000-8000-000000000003',
  seatCouple2: 'e1000005-0000-4000-8000-000000000004',
  coupleGroup: 'e1000006-0000-4000-8000-000000000001',
  typeNormal: 'e1000007-0000-4000-8000-000000000001',
  typeVip: 'e1000007-0000-4000-8000-000000000002',
  typeCouple: 'e1000007-0000-4000-8000-000000000003',
  ruleGlobalNormal: 'e1000008-0000-4000-8000-000000000001',
  ruleGlobalVip: 'e1000008-0000-4000-8000-000000000002',
  ruleGlobalCouple: 'e1000008-0000-4000-8000-000000000003',
  movie: 'e1000009-0000-4000-8000-000000000001',
  showtime: 'e1000010-0000-4000-8000-000000000001',
  showtimeDraft: 'e1000010-0000-4000-8000-000000000002',
  activeHold: 'e1000011-0000-4000-8000-000000000001',
  expiredHold: 'e1000011-0000-4000-8000-000000000002',
  ssNormal: 'e1000012-0000-4000-8000-000000000001',
  ssVip: 'e1000012-0000-4000-8000-000000000002',
  ssCouple1: 'e1000012-0000-4000-8000-000000000003',
  ssCouple2: 'e1000012-0000-4000-8000-000000000004',
};

const hasPgUrl = Boolean(process.env.CORE_TEST_DATABASE_URL);
const describeDb = hasPgUrl ? describe : describe.skip;

describeDb('Pkg2B V1b SeatMap single-snapshot CTE correctness (PG17)', () => {
  let ctx;
  let schemaHandle;
  let db;
  let store;
  let pricingRepository;
  let pricingService;
  let pricingProvider;
  let legacySvc;
  let fastSvc;

  beforeAll(async () => {
    ctx = await openIsolatedTestDatabase({
      envName: 'CORE_TEST_DATABASE_URL',
      expectedDatabase: 'cinebook_core_test',
      schemaPrefix: 'v1b_snap_',
      requiredExtension: 'btree_gist',
    });
    schemaHandle = await ctx.createSchema();
    db = schemaHandle.db;
    for (const migration of MIGRATIONS) {
      await migration.up(db);
    }

    const now = Date.now();
    const startAt = new Date(now + 4 * 60 * 60_000).toISOString();
    const endAt = new Date(now + 6 * 60 * 60_000).toISOString();
    const activeCreated = new Date(now).toISOString();
    const activeExp = new Date(now + 7 * 60_000).toISOString();
    const pastCreated = new Date(now - 20 * 60_000).toISOString();
    const pastExp = new Date(now - 13 * 60_000).toISOString();

    await db('users').insert([
      {
        id: IDS.user,
        email: 'v1b-snap@example.test',
        password_hash: '$2b$10$pkg2bSnapshotPlaceholderHashValue000000000000000000',
        full_name: 'V1b Snapshot Tester',
        status: 'ACTIVE',
      },
      {
        id: IDS.user2,
        email: 'v1b-snap-2@example.test',
        password_hash: '$2b$10$pkg2bSnapshotPlaceholderHashValue000000000000000000',
        full_name: 'V1b Snapshot Tester 2',
        status: 'ACTIVE',
      },
    ]);
    await db('cinema_clusters').insert([
      { id: IDS.clusterA, code: 'v1b-a', name: 'Cluster A', address: 'HCMC', status: 'ACTIVE' },
      { id: IDS.clusterB, code: 'v1b-b', name: 'Cluster B', address: 'Hanoi', status: 'ACTIVE' },
    ]);
    await db('cinemas').insert([
      {
        id: IDS.cinemaA,
        cluster_id: IDS.clusterA,
        name: 'Cinema A',
        address: 'District 1',
        status: 'ACTIVE',
      },
      {
        id: IDS.cinemaB,
        cluster_id: IDS.clusterA,
        name: 'Cinema B',
        address: 'District 3',
        status: 'ACTIVE',
      },
    ]);
    await db('rooms').insert({
      id: IDS.roomA,
      cinema_id: IDS.cinemaA,
      name: 'Room 1',
      screen_type: '2D',
      supported_formats: ['2D'],
      total_rows: 3,
      total_cols: 2,
      status: 'ACTIVE',
    });
    await db('seat_types').insert([
      { id: IDS.typeNormal, code: 'NORMAL', name: 'Thường' },
      { id: IDS.typeVip, code: 'VIP', name: 'VIP' },
      { id: IDS.typeCouple, code: 'COUPLE', name: 'Đôi' },
    ]);
    await db('pricing_rules').insert([
      {
        id: IDS.ruleGlobalNormal,
        name: 'Global NORMAL',
        scope_type: 'GLOBAL',
        scope_id: null,
        seat_type_id: IDS.typeNormal,
        format: null,
        price_vnd: 90000,
        priority: 10,
        status: 'ACTIVE',
      },
      {
        id: IDS.ruleGlobalVip,
        name: 'Global VIP',
        scope_type: 'GLOBAL',
        scope_id: null,
        seat_type_id: IDS.typeVip,
        format: null,
        price_vnd: 120000,
        priority: 10,
        status: 'ACTIVE',
      },
      {
        id: IDS.ruleGlobalCouple,
        name: 'Global COUPLE',
        scope_type: 'GLOBAL',
        scope_id: null,
        seat_type_id: IDS.typeCouple,
        format: null,
        price_vnd: 220000,
        priority: 10,
        status: 'ACTIVE',
      },
    ]);
    await db('seats').insert([
      {
        id: IDS.seatNormal,
        room_id: IDS.roomA,
        seat_type_id: IDS.typeNormal,
        seat_code: 'A01',
        row_label: 'A',
        seat_number: 1,
        display_order: 1,
        position_x: 0,
        position_y: 0,
        seat_group_id: null,
        status: 'ACTIVE',
      },
      {
        id: IDS.seatVip,
        room_id: IDS.roomA,
        seat_type_id: IDS.typeVip,
        seat_code: 'B01',
        row_label: 'B',
        seat_number: 1,
        display_order: 2,
        position_x: 0,
        position_y: 1,
        seat_group_id: null,
        status: 'ACTIVE',
      },
      {
        id: IDS.seatCouple1,
        room_id: IDS.roomA,
        seat_type_id: IDS.typeCouple,
        seat_code: 'C01',
        row_label: 'C',
        seat_number: 1,
        display_order: 3,
        position_x: 0,
        position_y: 2,
        seat_group_id: IDS.coupleGroup,
        status: 'ACTIVE',
      },
      {
        id: IDS.seatCouple2,
        room_id: IDS.roomA,
        seat_type_id: IDS.typeCouple,
        seat_code: 'C02',
        row_label: 'C',
        seat_number: 2,
        display_order: 3,
        position_x: 1,
        position_y: 2,
        seat_group_id: IDS.coupleGroup,
        status: 'ACTIVE',
      },
    ]);
    await db('movies').insert({
      id: IDS.movie,
      slug: 'v1b-test-movie',
      title: 'V1b Test Movie',
      duration_minutes: 120,
      status: 'now_showing',
      release_date: '2026-12-01',
    });
    await db('showtimes').insert([
      {
        id: IDS.showtime,
        movie_id: IDS.movie,
        cinema_id: IDS.cinemaA,
        room_id: IDS.roomA,
        format: '2D',
        start_at: startAt,
        end_at: endAt,
        buffer_minutes: 15,
        occupied_until_at: new Date(now + 6 * 60 * 60_000 + 15 * 60_000).toISOString(),
        sellable_seat_count: 4,
        status: 'on_sale',
        created_by: IDS.user,
      },
      {
        id: IDS.showtimeDraft,
        movie_id: IDS.movie,
        cinema_id: IDS.cinemaA,
        room_id: IDS.roomA,
        format: '2D',
        start_at: new Date(now + 10 * 60 * 60_000).toISOString(),
        end_at: new Date(now + 12 * 60 * 60_000).toISOString(),
        buffer_minutes: 15,
        occupied_until_at: new Date(now + 12 * 60 * 60_000 + 15 * 60_000).toISOString(),
        sellable_seat_count: null,
        status: 'draft',
        created_by: IDS.user,
      },
    ]);
    await db('seat_holds').insert([
      {
        id: IDS.activeHold,
        showtime_id: IDS.showtime,
        actor_type: 'CUSTOMER',
        user_id: IDS.user,
        client_ip_hash: null,
        hold_key_version: 1,
        status: 'ACTIVE',
        created_at: activeCreated,
        expires_at: activeExp,
        updated_at: activeCreated,
      },
      {
        id: IDS.expiredHold,
        showtime_id: IDS.showtime,
        actor_type: 'CUSTOMER',
        user_id: IDS.user2,
        client_ip_hash: null,
        hold_key_version: 1,
        status: 'ACTIVE',
        created_at: pastCreated,
        expires_at: pastExp,
        updated_at: pastCreated,
      },
    ]);
    await db('showtime_seats').insert([
      {
        id: IDS.ssNormal,
        showtime_id: IDS.showtime,
        seat_id: IDS.seatNormal,
        status: 'AVAILABLE',
      },
      {
        id: IDS.ssVip,
        showtime_id: IDS.showtime,
        seat_id: IDS.seatVip,
        status: 'HELD',
        current_hold_id: IDS.activeHold,
        hold_expires_at: activeExp,
      },
      {
        id: IDS.ssCouple1,
        showtime_id: IDS.showtime,
        seat_id: IDS.seatCouple1,
        status: 'HELD',
        current_hold_id: IDS.expiredHold,
        hold_expires_at: pastExp,
      },
      {
        id: IDS.ssCouple2,
        showtime_id: IDS.showtime,
        seat_id: IDS.seatCouple2,
        status: 'AVAILABLE',
      },
    ]);

    store = createPostgresSeatReservationStore(db);
    pricingRepository = createPricingRepository(db);
    pricingService = createPricingService({ repository: pricingRepository });
    pricingProvider = createTv2PricingProvider({ pricingService });

    legacySvc = createSeatReservationsService({
      store: { getSeatMapData: store.getSeatMapData },
      pricingProvider: { quoteShowtimeSeats: pricingProvider.quoteShowtimeSeats },
      holdSecret: HOLD_SECRET,
      ipHashPepper: IP_PEPPER,
    });
    fastSvc = createSeatReservationsService({
      store,
      pricingProvider,
      holdSecret: HOLD_SECRET,
      ipHashPepper: IP_PEPPER,
    });
  }, 60_000);

  afterAll(async () => {
    if (schemaHandle) await schemaHandle.close();
    if (ctx) await ctx.close();
  });

  it('enables snapshot opt-in only for default-clock Postgres pricing service', () => {
    expect(pricingRepository.isPostgresPricingRepository).toBe(true);
    expect(pricingService.supportsSnapshotQuote).toBe(true);
    expect(typeof pricingProvider.quoteShowtimeSeatsFromSnapshot).toBe('function');

    const customClockSvc = createPricingService({
      repository: pricingRepository,
      now: () => new Date('2026-12-28T00:00:00.000Z'),
    });
    expect(customClockSvc.supportsSnapshotQuote).toBe(false);
    expect(
      createTv2PricingProvider({ pricingService: customClockSvc }).quoteShowtimeSeatsFromSnapshot,
    ).toBeUndefined();

    const mockRepoSvc = createPricingService({ repository: { findCinemaScope: async () => null } });
    expect(mockRepoSvc.supportsSnapshotQuote).toBe(false);
  });

  it('matches legacy path byte-for-byte on types, nulls, enums, timestamps, ordering, expired hold normalization, and ETag', async () => {
    const legacy = await legacySvc.getSeatMap({ showtimeId: IDS.showtime });
    const fast = await fastSvc.getSeatMap({ showtimeId: IDS.showtime });

    expect(fast.etag).toBe(legacy.etag);
    expect(fast.data.showtime).toEqual(legacy.data.showtime);
    expect(fast.data.seatMap.seats).toEqual(legacy.data.seatMap.seats);
    expect(fast.data.seatMap.seats.map((s) => s.seatCode)).toEqual(['A01', 'B01', 'C01', 'C02']);

    const normal = fast.data.seatMap.seats[0];
    expect(normal.seatGroupId).toBeNull();
    expect(normal.holdExpiresAt).toBeNull();
    expect(typeof normal.priceVnd).toBe('number');
    expect(typeof normal.positionX).toBe('number');
    expect(typeof normal.positionY).toBe('number');

    const activeHeld = fast.data.seatMap.seats[1];
    expect(activeHeld.status).toBe('HELD');
    expect(activeHeld.holdExpiresAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

    // Expired hold must normalize to AVAILABLE with null holdExpiresAt
    const expiredNormalized = fast.data.seatMap.seats[2];
    expect(expiredNormalized.status).toBe('AVAILABLE');
    expect(expiredNormalized.holdExpiresAt).toBeNull();

    // Weak ETag 304 match
    const notMod = await fastSvc.getSeatMap({
      showtimeId: IDS.showtime,
      ifNoneMatch: `W/${fast.etag}`,
    });
    expect(notMod).toEqual({ notModified: true, etag: fast.etag });
  });

  it('enforces cinema/cluster scope isolation, pricing precedence, odd-VND COUPLE split, and ETag changes', async () => {
    const before = await fastSvc.getSeatMap({ showtimeId: IDS.showtime });
    const tempIds = [
      'e2000001-0000-4000-8000-000000000001',
      'e2000001-0000-4000-8000-000000000002',
      'e2000001-0000-4000-8000-000000000003',
      'e2000001-0000-4000-8000-000000000004',
    ];
    await db('pricing_rules').insert([
      {
        id: tempIds[0],
        name: 'Other Cinema Override',
        scope_type: 'CINEMA',
        scope_id: IDS.cinemaB,
        seat_type_id: IDS.typeNormal,
        format: null,
        price_vnd: 999000,
        priority: 999,
        status: 'ACTIVE',
      },
      {
        id: tempIds[1],
        name: 'Foreign Cluster Override',
        scope_type: 'CLUSTER',
        scope_id: IDS.clusterB,
        seat_type_id: IDS.typeNormal,
        format: null,
        price_vnd: 888000,
        priority: 999,
        status: 'ACTIVE',
      },
    ]);

    try {
      const afterForeign = await fastSvc.getSeatMap({ showtimeId: IDS.showtime });
      expect(afterForeign.etag).toBe(before.etag);
      expect(afterForeign.data.seatMap.seats[0].priceVnd).toBe(90000);

      await db('pricing_rules').insert([
        {
          id: tempIds[2],
          name: 'Target Cinema 2D NORMAL',
          scope_type: 'CINEMA',
          scope_id: IDS.cinemaA,
          seat_type_id: IDS.typeNormal,
          format: '2D',
          price_vnd: 105000,
          priority: 1,
          status: 'ACTIVE',
        },
        {
          id: tempIds[3],
          name: 'Target Cinema Odd COUPLE',
          scope_type: 'CINEMA',
          scope_id: IDS.cinemaA,
          seat_type_id: IDS.typeCouple,
          format: '2D',
          price_vnd: 220001,
          priority: 50,
          status: 'ACTIVE',
        },
      ]);

      const legacyAfter = await legacySvc.getSeatMap({ showtimeId: IDS.showtime });
      const fastAfter = await fastSvc.getSeatMap({ showtimeId: IDS.showtime });
      expect(fastAfter.etag).toBe(legacyAfter.etag);
      expect(fastAfter.etag).not.toBe(before.etag);
      expect(fastAfter.data.seatMap.seats[0].priceVnd).toBe(105000);

      const couple = fastAfter.data.seatMap.seats.slice(2, 4);
      expect(couple.map((s) => s.groupPriceVnd)).toEqual([220001, 220001]);
      expect(couple.map((s) => s.priceVnd).sort((a, b) => b - a)).toEqual([110001, 110000]);

      // Authoritative booking pricing quote stays unaffected
      const directQuote = await pricingService.quoteSeatPrices({
        cinemaId: IDS.cinemaA,
        format: '2D',
        seatTypeCodes: ['NORMAL', 'COUPLE'],
      });
      expect(directQuote.pricesBySeatType.NORMAL.priceVnd).toBe(105000);
      expect(directQuote.pricesBySeatType.COUPLE.groupPriceVnd).toBe(220001);
    } finally {
      await db('pricing_rules').whereIn('id', tempIds).delete();
    }
  });

  it('rejects missing/draft (404), started (409), missing rules (422), and binds non-UUID SQL safely', async () => {
    await expect(
      fastSvc.getSeatMap({ showtimeId: '00000000-0000-4000-8000-000000000999' }),
    ).rejects.toMatchObject({ status: 404, code: 'SHOWTIME_NOT_FOUND' });

    await expect(fastSvc.getSeatMap({ showtimeId: IDS.showtimeDraft })).rejects.toMatchObject({
      status: 404,
      code: 'SHOWTIME_NOT_FOUND',
    });

    await expect(fastSvc.getSeatMap({ showtimeId: "' OR '1'='1" })).rejects.toThrow();

    await db('showtimes').where({ id: IDS.showtime }).update({ status: 'started' });
    try {
      await expect(fastSvc.getSeatMap({ showtimeId: IDS.showtime })).rejects.toMatchObject({
        status: 409,
        code: 'SHOWTIME_NOT_ON_SALE',
      });
    } finally {
      await db('showtimes').where({ id: IDS.showtime }).update({ status: 'on_sale' });
    }

    await db('pricing_rules').where({ id: IDS.ruleGlobalNormal }).update({ status: 'INACTIVE' });
    try {
      await expect(fastSvc.getSeatMap({ showtimeId: IDS.showtime })).rejects.toMatchObject({
        status: 422,
        code: 'PRICING_RULE_NOT_FOUND',
      });
    } finally {
      await db('pricing_rules').where({ id: IDS.ruleGlobalNormal }).update({ status: 'ACTIVE' });
    }
  });

  it('returns consistent single-MVCC-snapshot state under concurrent pricing update and seat status change', async () => {
    let stop = false;
    const writer = (async () => {
      for (let i = 0; i < 12 && !stop; i += 1) {
        const alt = i % 2 === 0;
        await db.transaction(async (trx) => {
          await trx('pricing_rules')
            .where({ id: IDS.ruleGlobalNormal })
            .update({ price_vnd: alt ? 130000 : 90000 });
          await trx('showtime_seats')
            .where({ id: IDS.ssNormal })
            .update({ status: alt ? 'BLOCKED' : 'AVAILABLE' });
        });
      }
    })();

    const results = await Promise.all(
      Array.from({ length: 18 }, () => fastSvc.getSeatMap({ showtimeId: IDS.showtime })),
    );
    stop = true;
    await writer;

    await db('pricing_rules').where({ id: IDS.ruleGlobalNormal }).update({ price_vnd: 90000 });
    await db('showtime_seats').where({ id: IDS.ssNormal }).update({ status: 'AVAILABLE' });

    for (const r of results) {
      const a01 = r.data.seatMap.seats[0];
      expect(['90000:AVAILABLE', '130000:BLOCKED']).toContain(`${a01.priceVnd}:${a01.status}`);
    }
  });
});
