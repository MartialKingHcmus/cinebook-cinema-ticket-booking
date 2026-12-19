import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as catalog from '../src/db/migrations/202612140009_create_movies_and_genres.js';
import * as links from '../src/db/migrations/202612140010_create_movie_genres.js';
import * as showtimesMigration from '../src/modules/showtimes/migrations/202612140011_create_showtimes.js';
import { shouldRunTv3DbTests, startEphemeralPostgres } from './helpers/pg-container.js';

const ids = {
  user: '60000000-0000-4000-8000-000000000001',
  cinemaA: '30000000-0000-4000-8000-000000000001',
  cinemaB: '30000000-0000-4000-8000-000000000002',
  roomA1: '40000000-0000-4000-8000-000000000001',
  roomA2: '40000000-0000-4000-8000-000000000002',
  roomB1: '40000000-0000-4000-8000-000000000003',
  movie: '10000000-0000-4000-8000-000000000001',
};

const inSavepoint = (tx, fn) => tx.transaction((sp) => fn(sp));

const makeShowtime = (overrides = {}) => ({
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
});

async function createTargetPrerequisites(db) {
  // Minimal test-only DDL mirroring TV1 C01 (users) and TV2 C06/C07 (cinemas, rooms + UNIQUE (id, cinema_id)).
  await db.raw(`
    CREATE TABLE users (
      id uuid PRIMARY KEY
    );
    CREATE TABLE cinemas (
      id uuid PRIMARY KEY
    );
    CREATE TABLE rooms (
      id uuid PRIMARY KEY,
      cinema_id uuid NOT NULL REFERENCES cinemas (id) ON DELETE RESTRICT ON UPDATE NO ACTION,
      CONSTRAINT uq_rooms_id_cinema UNIQUE (id, cinema_id)
    );
  `);
}

async function seedTargetPrerequisites(db) {
  await db('users').insert({ id: ids.user });
  await db('cinemas').insert([{ id: ids.cinemaA }, { id: ids.cinemaB }]);
  await db('rooms').insert([
    { id: ids.roomA1, cinema_id: ids.cinemaA },
    { id: ids.roomA2, cinema_id: ids.cinemaA },
    { id: ids.roomB1, cinema_id: ids.cinemaB },
  ]);
  await db('movies').insert({
    id: ids.movie,
    title: 'Chuyến tàu cuối cùng',
    slug: 'chuyen-tau-cuoi-cung',
    duration_minutes: 120,
    status: 'now_showing',
  });
}

describe.skipIf(!shouldRunTv3DbTests)(
  'TV3 PostgreSQL 17 – Showtimes C11 (ERD-T04..T10, T13)',
  () => {
    let pg, db;

    beforeAll(async () => {
      pg = await startEphemeralPostgres({ maxPool: 10 });
      db = pg.db;
      await createTargetPrerequisites(db);
      await catalog.up(db);
      await links.up(db);
    }, 180000);

    afterAll(async () => {
      await pg?.stop();
    }, 30000);

    it('fails fast before TV1 provisions btree_gist, then migrates up/down/up without dropping btree_gist (ERD-T13)', async () => {
      await expect(showtimesMigration.up(db)).rejects.toThrow(
        'Missing PostgreSQL extension btree_gist',
      );

      await db.raw('CREATE EXTENSION IF NOT EXISTS btree_gist');
      await showtimesMigration.up(db);
      expect(await db.schema.hasTable('showtimes')).toBe(true);

      await showtimesMigration.down(db);
      expect(await db.schema.hasTable('showtimes')).toBe(false);
      const { rows } = await db.raw("SELECT 1 FROM pg_extension WHERE extname = 'btree_gist'");
      expect(rows).toHaveLength(1);

      await showtimesMigration.up(db);
      await seedTargetPrerequisites(db);
    });

    describe('constraints, FKs and exclusion (single-transaction)', () => {
      let trx;

      beforeEach(async () => {
        trx = await db.transaction();
      });

      afterEach(async () => {
        await trx.rollback();
      });

      it('inserts valid draft and published showtimes with UTC timestamps and defaults', async () => {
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

      it('blocks mismatched cinema/room pairs and protects room/cinema deletion or move (ERD-T04)', async () => {
        // Cinema A + Room belonging to Cinema B must fail composite FK
        await expect(
          inSavepoint(trx, (sp) =>
            sp('showtimes').insert(makeShowtime({ cinema_id: ids.cinemaA, room_id: ids.roomB1 })),
          ),
        ).rejects.toMatchObject({
          code: '23503',
          constraint: 'fk_showtimes_room_cinema',
        });

        const st = makeShowtime();
        await trx('showtimes').insert(st);

        // Moving room to another cinema while referenced by showtime must fail
        await expect(
          inSavepoint(trx, (sp) =>
            sp('rooms').where({ id: ids.roomA1 }).update({ cinema_id: ids.cinemaB }),
          ),
        ).rejects.toMatchObject({
          code: '23503',
          constraint: 'fk_showtimes_room_cinema',
        });

        // Deleting room or cinema with showtime must fail RESTRICT
        await expect(
          inSavepoint(trx, (sp) => sp('rooms').where({ id: ids.roomA1 }).del()),
        ).rejects.toMatchObject({
          code: '23503',
          constraint: 'fk_showtimes_room_cinema',
        });
        await expect(
          inSavepoint(trx, (sp) => sp('cinemas').where({ id: ids.cinemaA }).del()),
        ).rejects.toMatchObject({
          code: '23503',
        });
      });

      it('enforces created_by FK and protects user deletion (ERD-T05)', async () => {
        await expect(
          inSavepoint(trx, (sp) =>
            sp('showtimes').insert(makeShowtime({ created_by: randomUUID() })),
          ),
        ).rejects.toMatchObject({
          code: '23503',
          constraint: 'fk_showtimes_created_by',
        });

        await trx('showtimes').insert(makeShowtime());
        await expect(
          inSavepoint(trx, (sp) => sp('users').where({ id: ids.user }).del()),
        ).rejects.toMatchObject({
          code: '23503',
          constraint: 'fk_showtimes_created_by',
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
          {
            occupied_until_at: '2026-12-03T14:20:00.000Z',
          },
          'ck_showtimes_buffer_consistent',
        ],
        [
          'occupied_until_at before end_at',
          {
            occupied_until_at: '2026-12-03T13:55:00.000Z',
          },
          'ck_showtimes_buffer_consistent',
        ],
        [
          'infinite start_at',
          {
            start_at: '-infinity',
          },
          'ck_showtimes_time_finite',
        ],
        [
          'infinite end_at and occupied_until_at',
          {
            end_at: 'infinity',
            occupied_until_at: 'infinity',
          },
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
          await expect(trx('showtimes').insert(makeShowtime(patch))).rejects.toMatchObject({
            code: '23514',
            constraint,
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
        await expect(
          trx('showtimes').insert(makeShowtime({ [column]: null })),
        ).rejects.toMatchObject({
          code: '23502',
          column,
        });
      });

      it('enforces GiST exclusion for overlaps & buffer, allows touching boundary, different room, and self-update (ERD-T07)', async () => {
        const first = makeShowtime({
          start_at: '2026-12-03T12:00:00.000Z',
          end_at: '2026-12-03T14:00:00.000Z',
          occupied_until_at: '2026-12-03T14:15:00.000Z',
          status: 'on_sale',
          sellable_seat_count: 60,
        });
        await trx('showtimes').insert(first);

        // Direct overlap in same room (even as draft) -> 23P01
        await expect(
          inSavepoint(trx, (sp) =>
            sp('showtimes').insert(
              makeShowtime({
                start_at: '2026-12-03T13:00:00.000Z',
                end_at: '2026-12-03T15:00:00.000Z',
                occupied_until_at: '2026-12-03T15:15:00.000Z',
                status: 'draft',
              }),
            ),
          ),
        ).rejects.toMatchObject({
          code: '23P01',
          constraint: 'ex_showtimes_room_occupied',
        });

        // Overlap strictly inside 15-min cleanup buffer [14:00, 14:15) -> 23P01
        await expect(
          inSavepoint(trx, (sp) =>
            sp('showtimes').insert(
              makeShowtime({
                start_at: '2026-12-03T14:14:59.000Z',
                end_at: '2026-12-03T16:14:59.000Z',
                occupied_until_at: '2026-12-03T16:29:59.000Z',
                status: 'draft',
              }),
            ),
          ),
        ).rejects.toMatchObject({
          code: '23P01',
          constraint: 'ex_showtimes_room_occupied',
        });

        // Half-open boundary: starting at exact occupied_until_at (14:15:00Z) is ALLOWED
        const touching = makeShowtime({
          start_at: '2026-12-03T14:15:00.000Z',
          end_at: '2026-12-03T16:15:00.000Z',
          occupied_until_at: '2026-12-03T16:30:00.000Z',
          status: 'draft',
        });
        await expect(trx('showtimes').insert(touching)).resolves.toBeDefined();

        // Same exact time in another room is ALLOWED
        const otherRoom = makeShowtime({
          room_id: ids.roomA2,
          start_at: '2026-12-03T12:00:00.000Z',
          end_at: '2026-12-03T14:00:00.000Z',
          occupied_until_at: '2026-12-03T14:15:00.000Z',
        });
        await expect(trx('showtimes').insert(otherRoom)).resolves.toBeDefined();

        // Self-update shifting slightly within non-overlapping window does NOT conflict with itself
        await expect(
          trx('showtimes').where({ id: touching.id }).update({
            start_at: '2026-12-03T14:30:00.000Z',
            end_at: '2026-12-03T16:30:00.000Z',
            occupied_until_at: '2026-12-03T16:45:00.000Z',
          }),
        ).resolves.toBe(1);
      });

      it('preserves showtime snapshot when movie duration changes and blocks deleting referenced movie (ERD-T09/T10)', async () => {
        const st = makeShowtime();
        await trx('showtimes').insert(st);

        await trx('movies').where({ id: ids.movie }).update({ duration_minutes: 150 });
        const reloaded = await trx('showtimes').where({ id: st.id }).first();
        expect(reloaded.end_at.toISOString()).toBe(st.end_at);
        expect(reloaded.occupied_until_at.toISOString()).toBe(st.occupied_until_at);

        await expect(
          inSavepoint(trx, (sp) => sp('movies').where({ id: ids.movie }).del()),
        ).rejects.toMatchObject({
          code: '23503',
          constraint: 'fk_showtimes_movie',
        });
      });
    });

    describe('real PostgreSQL concurrency (ERD-T08)', () => {
      afterEach(async () => {
        await db('showtimes').del();
      });

      it('allows only one of two concurrent overlapping inserts into an empty room', async () => {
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

      it('allows only one of two concurrent room-change updates into the same overlapping slot', async () => {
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
  },
);
