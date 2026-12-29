import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as showtimesMigration from '../src/db/migrations/202612140011_create_showtimes.js';
import { findOverlappingShowtime } from '../src/modules/showtimes/showtimes.repository.js';
import { openIsolatedTestDatabase } from './support/postgres-test-database.js';

const migrations = new Map(
  Object.entries(import.meta.glob('../src/db/migrations/2026121400[01][0-9]_*.js', { eager: true }))
    .map(([path, mod]) => [path.split('/').at(-1), mod])
    .filter(([name]) => Number(name.slice(10, 12)) <= 11)
    .sort(([a], [b]) => a.localeCompare(b)),
);
const slots = ['01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11'];
const allMigrations = [...migrations.keys()];

const ids = {
  user: '60000000-0000-4000-8000-000000000091',
  clusterA: '20000000-0000-4000-8000-000000000091',
  clusterB: '20000000-0000-4000-8000-000000000092',
  cinemaA: '30000000-0000-4000-8000-000000000091',
  cinemaB: '30000000-0000-4000-8000-000000000092',
  roomA1: '40000000-0000-4000-8000-000000000091',
  roomA2: '40000000-0000-4000-8000-000000000092',
  roomB1: '40000000-0000-4000-8000-000000000093',
  movie: '10000000-0000-4000-8000-000000000091',
};

function migrationOptions(schemaName, names = allMigrations) {
  return {
    schemaName,
    migrationSource: {
      getMigrations: () => names,
      getMigrationName: (name) => name,
      getMigration: (name) => migrations.get(name),
    },
  };
}

function makeShowtime(overrides = {}) {
  return {
    id: randomUUID(),
    movie_id: ids.movie,
    cinema_id: ids.cinemaA,
    room_id: ids.roomA1,
    format: '2D',
    start_at: '2026-12-03T12:00:00.000Z',
    end_at: '2026-12-03T14:00:00.000Z',
    buffer_minutes: 15,
    occupied_until_at: '2026-12-03T14:15:00.000Z',
    sellable_seat_count: null,
    status: 'draft',
    created_by: ids.user,
    ...overrides,
  };
}

async function seedRealPrerequisites(db) {
  await db('users').insert({
    id: ids.user,
    email: 'tv3-c11-fixture@example.test',
    full_name: 'TV3 Showtime Fixture',
    password_hash: 'fixture-hash',
    status: 'ACTIVE',
  });
  await db('cinema_clusters').insert([
    { id: ids.clusterA, code: 'TV3-CL-A', name: 'Cluster A' },
    { id: ids.clusterB, code: 'TV3-CL-B', name: 'Cluster B' },
  ]);
  await db('cinemas').insert([
    { id: ids.cinemaA, cluster_id: ids.clusterA, name: 'Cinema A', address: 'Address A' },
    { id: ids.cinemaB, cluster_id: ids.clusterB, name: 'Cinema B', address: 'Address B' },
  ]);
  await db('rooms').insert([
    {
      id: ids.roomA1,
      cinema_id: ids.cinemaA,
      name: 'Room A1',
      screen_type: '2D',
      supported_formats: ['2D', '3D'],
    },
    {
      id: ids.roomA2,
      cinema_id: ids.cinemaA,
      name: 'Room A2',
      screen_type: 'IMAX',
      supported_formats: ['2D', 'IMAX'],
    },
    {
      id: ids.roomB1,
      cinema_id: ids.cinemaB,
      name: 'Room B1',
      screen_type: '2D',
      supported_formats: ['2D'],
    },
  ]);
  await db('movies').insert({
    id: ids.movie,
    title: 'Chuyến tàu cuối cùng',
    slug: 'chuyen-tau-cuoi-cung-c11',
    duration_minutes: 120,
    status: 'now_showing',
  });
}

async function withRows(db, run) {
  const trx = await db.transaction();
  try {
    await run(trx);
  } finally {
    await trx.rollback();
  }
}

function rejectDb(trx, statement, matcher) {
  // Run inside a savepoint so the parent transaction stays clean after expected PG errors.
  return expect(trx.transaction(statement)).rejects.toMatchObject(matcher);
}

describe('TV3 C11 showtimes migration (unit)', () => {
  it('exports up and down and registers slot 11 in Core migration chain C01-C11', () => {
    expect(typeof showtimesMigration.up).toBe('function');
    expect(typeof showtimesMigration.down).toBe('function');
    expect(allMigrations.map((name) => name.slice(10, 12))).toEqual(slots);
  });

  it('fails fast before CREATE TABLE when btree_gist is missing or off search_path', async () => {
    const missingKnex = { raw: vi.fn().mockResolvedValueOnce({ rows: [] }) };
    await expect(showtimesMigration.up(missingKnex)).rejects.toThrow(
      'Missing PostgreSQL extension btree_gist',
    );
    expect(missingKnex.raw).toHaveBeenCalledTimes(1);

    const offPathKnex = {
      raw: vi.fn().mockResolvedValueOnce({
        rows: [{ extname: 'btree_gist', on_search_path: false }],
      }),
    };
    await expect(showtimesMigration.up(offPathKnex)).rejects.toThrow(
      'not available on the connection search_path',
    );
    expect(offPathKnex.raw).toHaveBeenCalledTimes(1);
  });
});

const describeDatabaseSuite = describe.skipIf(
  !process.env.CORE_TEST_DATABASE_URL && !process.env.CI,
);

describeDatabaseSuite('TV3 PostgreSQL 17 – Showtimes C11 (ERD-T04..T10, T13)', () => {
  let context;
  let sharedSchema;

  async function withSchema(run) {
    const schema = await context.createSchema();
    try {
      await run(schema);
    } finally {
      await schema.close();
    }
  }

  beforeAll(async () => {
    context = await openIsolatedTestDatabase({
      envName: 'CORE_TEST_DATABASE_URL',
      expectedDatabase: 'cinebook_core_test',
      schemaPrefix: 'tv3_c11_',
      requiredExtension: 'btree_gist',
    });
    sharedSchema = await context.createSchema();
    await sharedSchema.db.migrate.latest(migrationOptions(sharedSchema.name));
    await seedRealPrerequisites(sharedSchema.db);
  }, 60000);

  afterAll(async () => {
    await context?.close();
  }, 30000);

  it('migrates full Core chain C01-C11 up, rolls back C11-C01 without dropping btree_gist, and rebuilds (ERD-T13)', async () => {
    await withSchema(async ({ db, name }) => {
      const [, applied] = await db.migrate.latest(migrationOptions(name));
      expect(applied).toEqual(allMigrations);
      for (const table of ['users', 'cinemas', 'rooms', 'movies', 'genres', 'showtimes']) {
        expect(await db.schema.withSchema(name).hasTable(table)).toBe(true);
      }

      const [, reverted] = await db.migrate.rollback(migrationOptions(name), true);
      expect(reverted.map((file) => file.slice(10, 12))).toEqual([...slots].reverse());
      expect(await db.schema.withSchema(name).hasTable('showtimes')).toBe(false);

      const { rows } = await db.raw("SELECT 1 FROM pg_extension WHERE extname = 'btree_gist'");
      expect(rows).toHaveLength(1);

      const [, reapplied] = await db.migrate.latest(migrationOptions(name));
      expect(reapplied).toEqual(allMigrations);
      expect(await db.schema.withSchema(name).hasTable('showtimes')).toBe(true);
    });
  });

  it('rejects C11 up in an isolated search_path where btree_gist is unavailable without mutating DB extensions', async () => {
    await withSchema(async ({ db, name }) => {
      const preC11 = allMigrations.filter((file) => Number(file.slice(10, 12)) <= 10);
      await db.migrate.latest(migrationOptions(name, preC11));

      await expect(
        db.transaction(async (trx) => {
          await trx.raw(`SET LOCAL search_path TO "${name}"`);
          await showtimesMigration.up(trx);
        }),
      ).rejects.toThrow('btree_gist is not available on the connection search_path');

      expect(await db.schema.withSchema(name).hasTable('showtimes')).toBe(false);
    });
  });

  describe('constraints, real FKs and GiST exclusion', () => {
    it('inserts valid draft and published showtimes with UTC timestamps and defaults', async () => {
      await withRows(sharedSchema.db, async (trx) => {
        const draft = makeShowtime();
        const [insertedDraft] = await trx('showtimes').insert(draft).returning('*');
        expect(insertedDraft).toMatchObject({
          id: draft.id,
          status: 'draft',
          buffer_minutes: 15,
          sellable_seat_count: null,
          created_at: expect.any(Date),
          updated_at: insertedDraft.created_at,
        });

        const published = makeShowtime({
          room_id: ids.roomA2,
          status: 'on_sale',
          sellable_seat_count: 48,
        });
        const [insertedPublished] = await trx('showtimes').insert(published).returning('*');
        expect(insertedPublished.sellable_seat_count).toBe(48);
      });
    });

    it('blocks mismatched cinema/room pairs and protects room/cinema deletion or move against real C06/C07 tables (ERD-T04)', async () => {
      await withRows(sharedSchema.db, async (trx) => {
        await rejectDb(
          trx,
          (sp) =>
            sp('showtimes').insert(makeShowtime({ cinema_id: ids.cinemaA, room_id: ids.roomB1 })),
          { code: '23503', constraint: 'fk_showtimes_room_cinema' },
        );

        await trx('showtimes').insert(makeShowtime());

        await rejectDb(
          trx,
          (sp) => sp('rooms').where({ id: ids.roomA1 }).update({ cinema_id: ids.cinemaB }),
          { code: '23503', constraint: 'fk_showtimes_room_cinema' },
        );

        await rejectDb(trx, (sp) => sp('rooms').where({ id: ids.roomA1 }).del(), {
          code: '23503',
          constraint: 'fk_showtimes_room_cinema',
        });

        await rejectDb(trx, (sp) => sp('cinemas').where({ id: ids.cinemaA }).del(), {
          code: '23503',
        });
      });
    });

    it('enforces created_by FK against real C01 users table and protects user deletion (ERD-T05)', async () => {
      await withRows(sharedSchema.db, async (trx) => {
        await rejectDb(
          trx,
          (sp) => sp('showtimes').insert(makeShowtime({ created_by: randomUUID() })),
          { code: '23503', constraint: 'fk_showtimes_created_by' },
        );

        await trx('showtimes').insert(makeShowtime());
        await rejectDb(trx, (sp) => sp('users').where({ id: ids.user }).del(), {
          code: '23503',
          constraint: 'fk_showtimes_created_by',
        });
      });
    });

    it.each([
      [
        'end_at equal to start_at',
        {
          start_at: '2026-12-03T12:00:00.000Z',
          end_at: '2026-12-03T12:00:00.000Z',
          occupied_until_at: '2026-12-03T12:15:00.000Z',
        },
        'ck_showtimes_end_after_start',
      ],
      [
        'end_at before start_at',
        {
          start_at: '2026-12-03T14:00:00.000Z',
          end_at: '2026-12-03T12:00:00.000Z',
          occupied_until_at: '2026-12-03T12:15:00.000Z',
        },
        'ck_showtimes_end_after_start',
      ],
      [
        'buffer_minutes != 15',
        {
          buffer_minutes: 10,
          occupied_until_at: '2026-12-03T14:10:00.000Z',
        },
        'ck_showtimes_buffer_mvp',
      ],
      [
        'occupied_until_at inconsistent with 15-min buffer',
        { occupied_until_at: '2026-12-03T14:20:00.000Z' },
        'ck_showtimes_buffer_consistent',
      ],
      [
        'occupied_until_at before end_at',
        { occupied_until_at: '2026-12-03T13:55:00.000Z' },
        'ck_showtimes_buffer_consistent',
      ],
      ['infinite start_at', { start_at: '-infinity' }, 'ck_showtimes_time_finite'],
      [
        'infinite end_at and occupied_until_at',
        { end_at: 'infinity', occupied_until_at: 'infinity' },
        'ck_showtimes_time_finite',
      ],
      ['invalid format', { format: '4DX' }, 'ck_showtimes_format'],
      ['invalid status', { status: 'cancelled' }, 'ck_showtimes_status'],
      [
        'draft with non-null sellable_seat_count',
        { status: 'draft', sellable_seat_count: 10 },
        'ck_showtimes_sellable_seat_count',
      ],
      [
        'on_sale with null sellable_seat_count',
        { status: 'on_sale', sellable_seat_count: null },
        'ck_showtimes_sellable_seat_count',
      ],
      [
        'on_sale with zero sellable_seat_count',
        { status: 'on_sale', sellable_seat_count: 0 },
        'ck_showtimes_sellable_seat_count',
      ],
      [
        'completed with negative sellable_seat_count',
        { status: 'completed', sellable_seat_count: -5 },
        'ck_showtimes_sellable_seat_count',
      ],
    ])(
      'rejects invalid time/buffer/status/capacity: %s (ERD-T06)',
      async (_label, patch, constraint) => {
        await withRows(sharedSchema.db, async (trx) => {
          await rejectDb(trx, (sp) => sp('showtimes').insert(makeShowtime(patch)), {
            code: '23514',
            constraint,
          });
        });
      },
    );

    it.each([
      'id',
      'movie_id',
      'cinema_id',
      'room_id',
      'format',
      'start_at',
      'end_at',
      'buffer_minutes',
      'occupied_until_at',
      'status',
      'created_by',
    ])('enforces NOT NULL on showtimes.%s (ERD-T06)', async (column) => {
      await withRows(sharedSchema.db, async (trx) => {
        await rejectDb(trx, (sp) => sp('showtimes').insert(makeShowtime({ [column]: null })), {
          code: '23502',
          column,
        });
      });
    });

    it('enforces GiST exclusion for overlaps & buffer, allows touching boundary, different room, and self-update (ERD-T07)', async () => {
      await withRows(sharedSchema.db, async (trx) => {
        await trx('showtimes').insert(
          makeShowtime({
            start_at: '2026-12-03T12:00:00.000Z',
            end_at: '2026-12-03T14:00:00.000Z',
            occupied_until_at: '2026-12-03T14:15:00.000Z',
            status: 'on_sale',
            sellable_seat_count: 60,
          }),
        );

        await rejectDb(
          trx,
          (sp) =>
            sp('showtimes').insert(
              makeShowtime({
                start_at: '2026-12-03T13:00:00.000Z',
                end_at: '2026-12-03T15:00:00.000Z',
                occupied_until_at: '2026-12-03T15:15:00.000Z',
                status: 'draft',
              }),
            ),
          { code: '23P01', constraint: 'ex_showtimes_room_occupied' },
        );

        await rejectDb(
          trx,
          (sp) =>
            sp('showtimes').insert(
              makeShowtime({
                start_at: '2026-12-03T14:14:59.000Z',
                end_at: '2026-12-03T16:14:59.000Z',
                occupied_until_at: '2026-12-03T16:29:59.000Z',
                status: 'draft',
              }),
            ),
          { code: '23P01', constraint: 'ex_showtimes_room_occupied' },
        );

        const touching = makeShowtime({
          start_at: '2026-12-03T14:15:00.000Z',
          end_at: '2026-12-03T16:15:00.000Z',
          occupied_until_at: '2026-12-03T16:30:00.000Z',
          status: 'draft',
        });
        await expect(trx('showtimes').insert(touching)).resolves.toBeDefined();

        const otherRoom = makeShowtime({
          room_id: ids.roomA2,
          start_at: '2026-12-03T12:00:00.000Z',
          end_at: '2026-12-03T14:00:00.000Z',
          occupied_until_at: '2026-12-03T14:15:00.000Z',
        });
        await expect(trx('showtimes').insert(otherRoom)).resolves.toBeDefined();

        await expect(
          trx('showtimes').where({ id: touching.id }).update({
            start_at: '2026-12-03T14:30:00.000Z',
            end_at: '2026-12-03T16:30:00.000Z',
            occupied_until_at: '2026-12-03T16:45:00.000Z',
          }),
        ).resolves.toBe(1);
      });
    });

    it('preserves showtime snapshot when movie duration changes and blocks deleting referenced movie (ERD-T09/T10)', async () => {
      await withRows(sharedSchema.db, async (trx) => {
        const st = makeShowtime();
        await trx('showtimes').insert(st);

        await trx('movies').where({ id: ids.movie }).update({ duration_minutes: 150 });
        const reloaded = await trx('showtimes').where({ id: st.id }).first();
        expect(reloaded.end_at.toISOString()).toBe(st.end_at);
        expect(reloaded.occupied_until_at.toISOString()).toBe(st.occupied_until_at);

        await rejectDb(trx, (sp) => sp('movies').where({ id: ids.movie }).del(), {
          code: '23503',
          constraint: 'fk_showtimes_movie',
        });
      });
    });
  });

  describe('real PostgreSQL concurrency in isolated schemas (ERD-T08)', () => {
    it('allows only one of two concurrent overlapping inserts into an empty room', async () => {
      await withSchema(async ({ db, name }) => {
        await db.migrate.latest(migrationOptions(name));
        await seedRealPrerequisites(db);

        let releaseBarrier;
        const barrier = new Promise((resolve) => {
          releaseBarrier = resolve;
        });
        let arrived = 0;
        const waitBoth = () => {
          arrived += 1;
          if (arrived === 2) releaseBarrier();
          return barrier;
        };

        const s1 = makeShowtime({
          start_at: '2026-12-04T12:00:00.000Z',
          end_at: '2026-12-04T14:00:00.000Z',
          occupied_until_at: '2026-12-04T14:15:00.000Z',
        });
        const s2 = makeShowtime({
          start_at: '2026-12-04T13:00:00.000Z',
          end_at: '2026-12-04T15:00:00.000Z',
          occupied_until_at: '2026-12-04T15:15:00.000Z',
        });

        const runInsert = (row) =>
          db.transaction(async (tx) => {
            await waitBoth();
            await tx('showtimes').insert(row);
          });

        const results = await Promise.allSettled([runInsert(s1), runInsert(s2)]);
        const fulfilled = results.filter((r) => r.status === 'fulfilled');
        const rejected = results.filter((r) => r.status === 'rejected');

        expect(fulfilled).toHaveLength(1);
        expect(rejected).toHaveLength(1);
        expect(rejected[0].reason).toMatchObject({
          code: '23P01',
          constraint: 'ex_showtimes_room_occupied',
        });
        expect(await db('showtimes')).toHaveLength(1);
      });
    });

    it('allows only one of two concurrent room-change updates into the same overlapping slot', async () => {
      await withSchema(async ({ db, name }) => {
        await db.migrate.latest(migrationOptions(name));
        await seedRealPrerequisites(db);

        const a = makeShowtime({
          room_id: ids.roomA1,
          start_at: '2026-12-05T12:00:00.000Z',
          end_at: '2026-12-05T14:00:00.000Z',
          occupied_until_at: '2026-12-05T14:15:00.000Z',
        });
        const b = makeShowtime({
          cinema_id: ids.cinemaB,
          room_id: ids.roomB1,
          start_at: '2026-12-05T13:00:00.000Z',
          end_at: '2026-12-05T15:00:00.000Z',
          occupied_until_at: '2026-12-05T15:15:00.000Z',
        });
        await db('showtimes').insert([a, b]);

        let releaseBarrier;
        const barrier = new Promise((resolve) => {
          releaseBarrier = resolve;
        });
        let arrived = 0;
        const waitBoth = () => {
          arrived += 1;
          if (arrived === 2) releaseBarrier();
          return barrier;
        };

        const moveToRoomA2 = (id) =>
          db.transaction(async (tx) => {
            await waitBoth();
            await tx('showtimes').where({ id }).update({
              cinema_id: ids.cinemaA,
              room_id: ids.roomA2,
            });
          });

        const results = await Promise.allSettled([moveToRoomA2(a.id), moveToRoomA2(b.id)]);
        const fulfilled = results.filter((r) => r.status === 'fulfilled');
        const rejected = results.filter((r) => r.status === 'rejected');

        expect(fulfilled).toHaveLength(1);
        expect(rejected).toHaveLength(1);
        expect(rejected[0].reason).toMatchObject({
          code: '23P01',
          constraint: 'ex_showtimes_room_occupied',
        });

        const rowsInA2 = await db('showtimes').where({ room_id: ids.roomA2 });
        expect(rowsInA2).toHaveLength(1);
      });
    });

    it('uses ex_showtimes_room_occupied GiST index in findOverlappingShowtime while preserving half-open and excludeShowtimeId semantics (DB-PERF-01 Q7e)', async () => {
      await withSchema(async ({ db, name }) => {
        await db.migrate.latest(migrationOptions(name));
        await seedRealPrerequisites(db);

        // Seed 600 non-overlapping showtimes across 3 rooms so the planner prefers the GiST index over Seq Scan.
        const baseMs = Date.UTC(2027, 0, 1, 0, 0, 0);
        const roomList = [
          { roomId: ids.roomA1, cinemaId: ids.cinemaA },
          { roomId: ids.roomA2, cinemaId: ids.cinemaA },
          { roomId: ids.roomB1, cinemaId: ids.cinemaB },
        ];
        const rows = [];
        for (let day = 0; day < 50; day += 1) {
          for (const { roomId, cinemaId } of roomList) {
            for (let slot = 0; slot < 4; slot += 1) {
              const startMs = baseMs + day * 86_400_000 + slot * 4 * 3_600_000;
              const endMs = startMs + 120 * 60_000;
              const occupiedMs = endMs + 15 * 60_000;
              rows.push(
                makeShowtime({
                  cinema_id: cinemaId,
                  room_id: roomId,
                  format: '2D',
                  start_at: new Date(startMs).toISOString(),
                  end_at: new Date(endMs).toISOString(),
                  occupied_until_at: new Date(occupiedMs).toISOString(),
                }),
              );
            }
          }
        }
        await db.batchInsert('showtimes', rows, 200);
        await db.raw('ANALYZE showtimes');

        const target = rows[0]; // roomA1: [2027-01-01T00:00:00Z, 2027-01-01T02:15:00Z)

        // 1. Inside buffer overlap (1 second before occupied_until_at) -> detects conflict
        const overlap = await findOverlappingShowtime(db, {
          roomId: target.room_id,
          startAt: '2027-01-01T02:14:59.000Z',
          occupiedUntilAt: '2027-01-01T03:59:59.000Z',
        });
        expect(overlap?.id).toBe(target.id);

        // 2. Exact touching boundary at occupied_until_at -> no overlap
        const touching = await findOverlappingShowtime(db, {
          roomId: target.room_id,
          startAt: '2027-01-01T02:15:00.000Z',
          occupiedUntilAt: '2027-01-01T04:00:00.000Z',
        });
        expect(touching).toBeUndefined();

        // 3. excludeShowtimeId ignores self during PATCH
        const excludedSelf = await findOverlappingShowtime(db, {
          roomId: target.room_id,
          startAt: target.start_at,
          occupiedUntilAt: target.occupied_until_at,
          excludeShowtimeId: target.id,
        });
        expect(excludedSelf).toBeUndefined();

        // 4. Reversed/empty window returns undefined cleanly without PG range error
        const emptyWindow = await findOverlappingShowtime(db, {
          roomId: target.room_id,
          startAt: '2027-01-01T02:15:00.000Z',
          occupiedUntilAt: '2027-01-01T02:15:00.000Z',
        });
        expect(emptyWindow).toBeUndefined();

        // 5. Capture actual SQL emitted by findOverlappingShowtime and verify GiST Index Scan plan
        let captured = null;
        const onQuery = (q) => {
          captured = { sql: q.sql, bindings: q.bindings };
        };
        db.on('query', onQuery);
        try {
          await findOverlappingShowtime(db, {
            roomId: target.room_id,
            startAt: '2027-01-01T02:14:59.000Z',
            occupiedUntilAt: '2027-01-01T03:59:59.000Z',
          });
        } finally {
          db.off('query', onQuery);
        }

        const rawKnexSql = captured.sql.replace(/\$\d+/g, '?');
        const { rows: planRows } = await db.raw(
          `EXPLAIN (ANALYZE, BUFFERS) ${rawKnexSql}`,
          captured.bindings,
        );
        const planText = planRows.map((r) => r['QUERY PLAN']).join('\n');
        expect(planText).toContain('ex_showtimes_room_occupied');
      });
    });
  });
});
