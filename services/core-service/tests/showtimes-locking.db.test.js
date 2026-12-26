import { createCinemasService } from '../src/modules/cinemas/cinemas.service.js';
import { createCinemasRepository } from '../src/modules/cinemas/cinemas.repository.js';
import { createSeatsService } from '../src/modules/seats/seats.service.js';
import { createSeatsRepository } from '../src/modules/seats/seats.repository.js';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openIsolatedTestDatabase } from './support/postgres-test-database.js';
import { backendPid, withShowtimeRace } from './support/showtimes-race.js';
import { createShowtimesService } from '../src/modules/showtimes/showtimes.service.js';
import { createMoviesService } from '../src/modules/movies/movies.service.js';
import * as movieRepository from '../src/modules/movies/movies.repository.js';
import {
  CINEMA_IDS,
  CLUSTER_IDS,
  ROOM_IDS,
  seed as seedRooms,
} from '../src/db/seeds/02_tv2_cinema_room_seat.js';
import { seed as seedPrices } from '../src/db/seeds/04_tv2_pricing_combo.js';
import { seed as seedMovies } from '../src/db/seeds/05_tv3_movie_genre.js';

const modules = new Map(
  Object.entries(import.meta.glob('../src/db/migrations/*.js', { eager: true }))
    .map(([path, mod]) => [path.split('/').at(-1), mod])
    .sort(([a], [b]) => a.localeCompare(b)),
);
const actor = { id: '60000000-0000-4000-8000-000000000091', roles: ['admin'], clusterIds: [] };
const movieId = '10000000-0000-4000-8000-000000000001';
const payload = {
  movieId,
  cinemaId: CINEMA_IDS.NGUYEN_TRAI,
  roomId: ROOM_IDS.NT_IMAX_01,
  format: '2D',
  startAt: '2029-06-20T12:00:00.000Z',
};

describe.skipIf(!process.env.CORE_TEST_DATABASE_URL && !process.env.CI)(
  'Showtime cross-module locking on real C01-C16',
  () => {
    let context, schema, db;
    beforeAll(async () => {
      context = await openIsolatedTestDatabase({
        envName: 'CORE_TEST_DATABASE_URL',
        expectedDatabase: 'cinebook_core_test',
        schemaPrefix: 'tv3_lock_',
        requiredExtension: 'btree_gist',
      });
    });
    beforeEach(async () => {
      schema = await context.createSchema();
      db = schema.db;
      await db.migrate.latest({
        schemaName: schema.name,
        migrationSource: {
          getMigrations: () => [...modules.keys()],
          getMigrationName: (name) => name,
          getMigration: (name) => modules.get(name),
        },
      });
      await db('users').insert({
        id: actor.id,
        email: 'lock-test@example.test',
        full_name: 'Lock Fixture',
        password_hash: 'fixture',
        status: 'ACTIVE',
      });
      await seedRooms(db);
      await seedPrices(db);
      await seedMovies(db);
    });
    afterEach(async () => {
      await schema?.close();
    });
    afterAll(async () => {
      await context?.close();
    });

    // Explicit fixture adapters exercise real TV4 tables in the SAME transaction.
    // Runtime defaults remain fail-closed pending a TV4-owned production adapter.
    const references = {
      async hasShowtimeReferences(trx, id) {
        for (const table of ['showtime_seats', 'seat_holds', 'bookings']) {
          if (await trx(table).where({ showtime_id: id }).first('id')) return true;
        }
        return false;
      },
    };
    const seats = {
      async initializeShowtimeSeats(trx, { showtime, activeSeats }) {
        await trx('showtime_seats')
          .insert(activeSeats.map((seat) => ({ showtime_id: showtime.id, seat_id: seat.id })))
          .onConflict(['showtime_id', 'seat_id'])
          .ignore();
        return { sellableSeatCount: activeSeats.length };
      },
    };
    const service = (hooks = {}, options = {}) =>
      createShowtimesService({
        database: db,
        bookingReferenceAdapter: references,
        seatSetAdapter: seats,
        hooks,
        ...options,
      });
    const catalog = (before, after) =>
      createMoviesService({
        database: db,
        moviesRepository: {
          ...movieRepository,
          async findMovieById(trx, id, options) {
            if (options?.forUpdate) await before?.(trx);
            const row = await movieRepository.findMovieById(trx, id, options);
            if (options?.forUpdate) await after?.(trx);
            return row;
          },
        },
      });

    const hierarchyService = (table, before, after) => {
      const base = createCinemasRepository(db);
      const method = table === 'cinemas' ? 'findCinemaByIdForUpdate' : 'findClusterByIdForUpdate';
      return createCinemasService({
        repository: {
          ...base,
          transaction: (callback) =>
            db.transaction(async (trx) => {
              await before?.(trx);
              return callback(trx);
            }),
          [method]: async (id, trx) => {
            const row = await base[method](id, trx);
            await after?.(trx);
            return row;
          },
        },
      });
    };
    const layoutService = (before, after) => {
      const base = createSeatsRepository(db);
      return createSeatsService({
        repository: {
          ...base,
          transaction: (callback) =>
            db.transaction(async (trx) => {
              await before?.(trx);
              return callback(trx);
            }),
          findRoomForUpdate: async (id, trx) => {
            const row = await base.findRoomForUpdate(id, trx);
            await after?.(trx);
            return row;
          },
        },
      });
    };

    it('does not consume a Movie inserted after the missing row was scanned for locking', async () => {
      const missingId = randomUUID();
      const late = service({
        afterRoomLock: async () =>
          db('movies').insert({
            id: missingId,
            title: 'Inserted after lock scan',
            slug: 'late-inserted-movie',
            duration_minutes: 120,
            status: 'now_showing',
          }),
      });
      await expect(
        late.createShowtime(actor, { ...payload, movieId: missingId }),
      ).rejects.toMatchObject({ code: 'REFERENCE_INVALID' });
      expect(await db('movies').where({ id: missingId }).first()).toBeDefined();
      expect(await db('showtimes')).toHaveLength(0);
    });

    it('fails closed without required adapters and leaves draft/snapshots unchanged', async () => {
      const plain = createShowtimesService({ database: db });
      const draft = await plain.createShowtime(actor, payload);
      await expect(plain.patchShowtime(actor, draft.id, { format: '3D' })).rejects.toMatchObject({
        code: 'DEPENDENCY_UNAVAILABLE',
        status: 503,
      });
      await expect(plain.publishShowtime(actor, draft.id)).rejects.toMatchObject({
        code: 'DEPENDENCY_UNAVAILABLE',
        status: 503,
      });
      expect((await db('showtimes').where({ id: draft.id }).first()).status).toBe('draft');
      expect(await db('showtime_seats')).toHaveLength(0);
    });

    it('rolls back partial seat initialization, then publishes atomically and idempotently on C12', async () => {
      const draft = await service().createShowtime(actor, payload);
      const broken = service(
        {},
        {
          seatSetAdapter: {
            async initializeShowtimeSeats(trx, args) {
              await seats.initializeShowtimeSeats(trx, args);
              throw new Error('fixture adapter failure');
            },
          },
        },
      );
      await expect(broken.publishShowtime(actor, draft.id)).rejects.toThrow(
        'fixture adapter failure',
      );
      expect(await db('showtime_seats')).toHaveLength(0);
      expect((await db('showtimes').where({ id: draft.id }).first()).status).toBe('draft');
      const first = await service().publishShowtime(actor, draft.id);
      const snapshot = await db('showtime_seats').orderBy('id');
      expect(snapshot.length).toBeGreaterThan(0);
      await service().publishShowtime(actor, draft.id);
      expect(await db('showtime_seats').orderBy('id')).toEqual(snapshot);
      expect((await db('showtimes').where({ id: draft.id }).first()).sellable_seat_count).toBe(
        snapshot.length,
      );
      expect(first.status).toBe('on_sale');
    });

    it('checks real TV4 references before mutating a draft', async () => {
      const draft = await service().createShowtime(actor, payload);
      const seat = await db('seats').where({ room_id: payload.roomId }).first();
      await db('showtime_seats').insert({ showtime_id: draft.id, seat_id: seat.id });
      await expect(
        service().patchShowtime(actor, draft.id, { format: '3D' }),
      ).rejects.toMatchObject({ code: 'SHOWTIME_LOCKED' });
    });

    it.each([
      ['duration', { durationMinutes: 135 }],
      ['slug', { slug: 'changed-before-schedule' }],
      ['hidden', { status: 'hidden' }],
    ])(
      'rechecks Movie %s policy when Showtime create wins the lock first',
      async (_name, patch) => {
        await withShowtimeRace(db, async (race) => {
          const held = race.gate(),
            release = race.gate(),
            waiting = race.gate();
          const create = race.track(
            service({
              afterRoomLock: async ({ trx }) => {
                held.resolve(await backendPid(trx));
                await release.promise;
              },
            }).createShowtime(actor, payload),
          );
          const blocker = await race.ready(held, create);
          const mutate = race.track(
            catalog(async (trx) => waiting.resolve(await backendPid(trx))).patchMovie(
              movieId,
              patch,
            ),
          );
          const waiter = await race.ready(waiting, mutate);
          await race.blocked(blocker, waiter);
          release.resolve();
          await create;
          await expect(mutate).rejects.toMatchObject({ code: 'MOVIE_IN_USE' });
        });
      },
    );

    it.each([
      ['duration', { durationMinutes: 135 }],
      ['slug', { slug: 'changed-before-schedule' }],
      ['hidden', { status: 'hidden' }],
    ])('reads current Movie %s after waiting for a catalog mutation', async (name, patch) => {
      await withShowtimeRace(db, async (race) => {
        const held = race.gate(),
          release = race.gate(),
          waiting = race.gate();
        const mutate = race.track(
          catalog(null, async (trx) => {
            held.resolve(await backendPid(trx));
            await release.promise;
          }).patchMovie(movieId, patch),
        );
        const blocker = await race.ready(held, mutate);
        const create = race.track(
          service({
            transactionStarted: async ({ trx }) => waiting.resolve(await backendPid(trx)),
          }).createShowtime(actor, payload),
        );
        const waiter = await race.ready(waiting, create);
        await race.blocked(blocker, waiter);
        release.resolve();
        await mutate;
        const draft = await create;
        expect(Date.parse(draft.endAt) - Date.parse(draft.startAt)).toBe(
          (name === 'duration' ? 135 : 120) * 60000,
        );
        if (name === 'hidden')
          await expect(service().publishShowtime(actor, draft.id)).rejects.toMatchObject({
            code: 'MOVIE_NOT_PUBLIC',
          });
      });
    });

    it.each(['catalog-first', 'publish-first'])(
      'serializes catalog mutation vs publish (%s)',
      async (order) => {
        const draft = await service().createShowtime(actor, payload);
        await withShowtimeRace(db, async (race) => {
          const held = race.gate(),
            release = race.gate(),
            waiting = race.gate();
          let mutate, publish, first, second;
          if (order === 'catalog-first') {
            mutate = race.track(
              catalog(null, async (trx) => {
                held.resolve(await backendPid(trx));
                await release.promise;
              }).patchMovie(movieId, { durationMinutes: 135 }),
            );
            first = mutate;
          } else {
            publish = race.track(
              service({
                afterRoomLock: async ({ trx }) => {
                  held.resolve(await backendPid(trx));
                  await release.promise;
                },
              }).publishShowtime(actor, draft.id),
            );
            first = publish;
          }
          const blocker = await race.ready(held, first);
          if (order === 'catalog-first') {
            publish = race.track(
              service({
                transactionStarted: async ({ trx }) => waiting.resolve(await backendPid(trx)),
              }).publishShowtime(actor, draft.id),
            );
            second = publish;
          } else {
            mutate = race.track(
              catalog(async (trx) => waiting.resolve(await backendPid(trx))).patchMovie(movieId, {
                durationMinutes: 135,
              }),
            );
            second = mutate;
          }
          const waiter = await race.ready(waiting, second);
          await race.blocked(blocker, waiter);
          release.resolve();
          await expect(mutate).rejects.toMatchObject({ code: 'MOVIE_IN_USE' });
          expect((await publish).status).toBe('on_sale');
        });
      },
    );

    it.each([
      ['publish', 'room'],
      ['patch', 'room'],
      ['publish', 'movie'],
      ['patch', 'movie'],
    ])('retries %s when source %s changes after peek', async (operation, change) => {
      const draft = await service().createShowtime(actor, payload);
      const thirdRoomId = randomUUID();
      const originalRoom = await db('rooms').where({ id: payload.roomId }).first();
      await db('rooms').insert({
        ...originalRoom,
        id: thirdRoomId,
        name: 'Concurrent move target',
      });
      await withShowtimeRace(db, async (race) => {
        const peeked = race.gate(),
          release = race.gate();
        let attempts = 0;
        const stale = service({
          beforeResourceLocks: async () => {
            if (attempts++ === 0) {
              peeked.resolve();
              await release.promise;
            }
          },
        });
        const task = race.track(
          operation === 'publish'
            ? stale.publishShowtime(actor, draft.id)
            : stale.patchShowtime(actor, draft.id, { roomId: thirdRoomId, format: '2D' }),
        );
        await race.ready(peeked, task);
        await service().patchShowtime(
          actor,
          draft.id,
          change === 'room'
            ? { roomId: ROOM_IDS.NT_2D_02 }
            : { movieId: '10000000-0000-4000-8000-000000000002' },
        );
        const expectedRoomId = change === 'room' ? ROOM_IDS.NT_2D_02 : payload.roomId;
        release.resolve();
        await task;
        expect(attempts).toBe(2);
        const current = await db('showtimes').where({ id: draft.id }).first();
        expect(current.room_id).toBe(operation === 'patch' ? thirdRoomId : expectedRoomId);
        if (operation === 'publish') {
          const snapshots = await db('showtime_seats as ss')
            .join('seats as s', 's.id', 'ss.seat_id')
            .select('s.room_id');
          expect(snapshots.length).toBeGreaterThan(0);
          expect(snapshots.every((s) => s.room_id === expectedRoomId)).toBe(true);
        }
      });
    });

    it('serializes opposite room/movie moves by the same sorted source/target lock set', async () => {
      const a = await service().createShowtime(actor, payload);
      const b = await service().createShowtime(actor, {
        ...payload,
        roomId: ROOM_IDS.NT_2D_02,
        movieId: '10000000-0000-4000-8000-000000000002',
        startAt: '2029-06-21T12:00:00.000Z',
      });
      await withShowtimeRace(db, async (race) => {
        const held = race.gate(),
          release = race.gate(),
          waiting = race.gate();
        const first = race.track(
          service({
            afterRoomLock: async ({ trx }) => {
              held.resolve(await backendPid(trx));
              await release.promise;
            },
          }).patchShowtime(actor, a.id, {
            roomId: ROOM_IDS.NT_2D_02,
            movieId: '10000000-0000-4000-8000-000000000002',
          }),
        );
        const blocker = await race.ready(held, first);
        const second = race.track(
          service({
            transactionStarted: async ({ trx }) => waiting.resolve(await backendPid(trx)),
          }).patchShowtime(actor, b.id, { roomId: payload.roomId, movieId }),
        );
        const waiter = await race.ready(waiting, second);
        await race.blocked(blocker, waiter);
        release.resolve();
        expect((await first).roomId).toBe(ROOM_IDS.NT_2D_02);
        expect((await second).roomId).toBe(payload.roomId);
      });
    });

    it('revalidates manager scope when cinema hierarchy changes after discovery', async () => {
      await withShowtimeRace(db, async (race) => {
        const peeked = race.gate(),
          release = race.gate();
        const manager = {
          ...actor,
          roles: ['manager'],
          clusterIdsByRole: { manager: [CLUSTER_IDS.HCM_CENTRAL] },
          clusterIds: [CLUSTER_IDS.HCM_CENTRAL],
        };
        const task = race.track(
          service({
            beforeResourceLocks: async () => {
              peeked.resolve();
              await release.promise;
            },
          }).createShowtime(manager, payload),
        );
        await race.ready(peeked, task);
        await db('cinemas')
          .where({ id: payload.cinemaId })
          .update({ cluster_id: CLUSTER_IDS.HN_CENTRAL });
        release.resolve();
        await expect(task).rejects.toMatchObject({ status: 404, code: 'RESOURCE_NOT_FOUND' });
        expect(await db('showtimes')).toHaveLength(0);
      });
    });

    it('stops after three lock-set retries and returns a contract-safe dependency error', async () => {
      const draft = await service().createShowtime(actor, payload);
      let attempts = 0;
      const changing = service({
        beforeResourceLocks: async () => {
          attempts++;
          await db('showtimes')
            .where({ id: draft.id })
            .update({ movie_id: attempts % 2 ? '10000000-0000-4000-8000-000000000002' : movieId });
        },
      });
      await expect(changing.patchShowtime(actor, draft.id, { format: '2D' })).rejects.toMatchObject(
        { code: 'DEPENDENCY_UNAVAILABLE', status: 503 },
      );
      expect(attempts).toBe(3);
    });

    it.each(['cinema_clusters', 'cinemas'])(
      'rereads %s ACTIVE state after a hierarchy mutation wins',
      async (table) => {
        const id = table === 'cinemas' ? payload.cinemaId : CLUSTER_IDS.HCM_CENTRAL;
        await withShowtimeRace(db, async (race) => {
          const held = race.gate(),
            release = race.gate(),
            waiting = race.gate();
          const hierarchy = hierarchyService(table, null, async (trx) => {
            held.resolve(await backendPid(trx));
            await release.promise;
          });
          const writer = race.track(
            table === 'cinemas'
              ? hierarchy.updateCinema(id, { status: 'INACTIVE' })
              : hierarchy.updateCluster(id, { status: 'INACTIVE' }),
          );
          const blocker = await race.ready(held, writer);
          const create = race.track(
            service({
              transactionStarted: async ({ trx }) => waiting.resolve(await backendPid(trx)),
            }).createShowtime(actor, payload),
          );
          const waiter = await race.ready(waiting, create);
          await race.blocked(blocker, waiter);
          release.resolve();
          await writer;
          await expect(create).rejects.toMatchObject({ code: 'REFERENCE_INVALID' });
          expect(await db('showtimes')).toHaveLength(0);
        });
      },
    );

    it('keeps hierarchy mutation behind an in-flight create, then sees its blocking showtime', async () => {
      await withShowtimeRace(db, async (race) => {
        const held = race.gate(),
          release = race.gate(),
          waiting = race.gate();
        const create = race.track(
          service({
            afterRoomLock: async ({ trx }) => {
              held.resolve(await backendPid(trx));
              await release.promise;
            },
          }).createShowtime(actor, payload),
        );
        const blocker = await race.ready(held, create);
        const writer = race.track(
          hierarchyService('cinemas', async (trx) =>
            waiting.resolve(await backendPid(trx)),
          ).updateCinema(payload.cinemaId, { status: 'INACTIVE' }),
        );
        const waiter = await race.ready(waiting, writer);
        await race.blocked(blocker, waiter);
        release.resolve();
        await create;
        await expect(writer).rejects.toMatchObject({ code: 'CINEMA_IN_USE' });
      });
    });

    it.each(['layout-first', 'publish-first'])(
      'serializes layout replacement and publish (%s)',
      async (order) => {
        const draft = await service().createShowtime(actor, payload);
        await withShowtimeRace(db, async (race) => {
          const held = race.gate(),
            release = race.gate(),
            waiting = race.gate();
          let writer, publish, first, second;
          const current = await layoutService().getRoomSeats(payload.roomId, { isAdmin: true });
          const replacement = {
            totalRows: current.totalRows,
            totalCols: current.totalCols,
            seats: current.seats.map((seat) => ({ ...seat, status: 'INACTIVE' })),
          };
          const layout = async (firstWriter) =>
            layoutService(
              firstWriter ? null : async (trx) => waiting.resolve(await backendPid(trx)),
              firstWriter
                ? async (trx) => {
                    held.resolve(await backendPid(trx));
                    await release.promise;
                  }
                : null,
            ).replaceRoomSeats(payload.roomId, replacement);
          if (order === 'layout-first') {
            writer = race.track(layout(true));
            first = writer;
          } else {
            publish = race.track(
              service({
                afterRoomLock: async ({ trx }) => {
                  held.resolve(await backendPid(trx));
                  await release.promise;
                },
              }).publishShowtime(actor, draft.id),
            );
            first = publish;
          }
          const blocker = await race.ready(held, first);
          if (order === 'layout-first') {
            publish = race.track(
              service({
                transactionStarted: async ({ trx }) => waiting.resolve(await backendPid(trx)),
              }).publishShowtime(actor, draft.id),
            );
            second = publish;
          } else {
            writer = race.track(layout(false));
            second = writer;
          }
          const waiter = await race.ready(waiting, second);
          await race.blocked(blocker, waiter);
          release.resolve();
          if (order === 'layout-first') {
            await writer;
            await expect(publish).rejects.toMatchObject({ code: 'SHOWTIME_NOT_SELLABLE' });
          } else {
            expect((await publish).status).toBe('on_sale');
            await expect(writer).rejects.toMatchObject({ code: 'SEAT_IN_USE' });
          }
        });
      },
    );

    it('uses the clock after a lock wait crossing start_at, not transaction start time', async () => {
      const draft = await service().createShowtime(actor, payload);
      await withShowtimeRace(db, async (race) => {
        const held = race.gate(),
          release = race.gate(),
          waiting = race.gate();
        let waiterStarted;
        const writer = race.track(
          db.transaction(async (trx) => {
            await trx('rooms').where({ id: payload.roomId }).forUpdate().first();
            held.resolve(await backendPid(trx));
            await release.promise;
            await trx.raw(
              `WITH boundary AS (
              SELECT ?::timestamptz + (clock_timestamp() - ?::timestamptz) / 2 AS stamp
            ) UPDATE showtimes SET start_at = stamp,
              end_at = stamp + interval '120 minutes',
              occupied_until_at = stamp + interval '135 minutes'
              FROM boundary WHERE id = ?`,
              [waiterStarted, waiterStarted, draft.id],
            );
          }),
        );
        const blocker = await race.ready(held, writer);
        const publish = race.track(
          service({
            transactionStarted: async ({ trx }) => {
              const {
                rows: [row],
              } = await trx.raw('select transaction_timestamp()::text as started');
              waiterStarted = row.started;
              waiting.resolve(await backendPid(trx));
            },
          }).publishShowtime(actor, draft.id),
        );
        const waiter = await race.ready(waiting, publish);
        await race.blocked(blocker, waiter);
        release.resolve();
        await writer;
        const {
          rows: [boundary],
        } = await db.raw(
          'select start_at > ?::timestamptz as crossed from showtimes where id = ?',
          [waiterStarted, draft.id],
        );
        expect(boundary.crossed).toBe(true);
        await expect(publish).rejects.toMatchObject({ code: 'SHOWTIME_NOT_SELLABLE' });
        expect((await db('showtimes').where({ id: draft.id }).first()).status).toBe('draft');
        expect(await db('showtime_seats')).toHaveLength(0);
      });
    });

    it('rolls back C12 initialization when seatSetAdapter returns inconsistent positive sellableSeatCount (F02)', async () => {
      const draft = await service().createShowtime(actor, payload);
      const inconsistent = service(
        {},
        {
          seatSetAdapter: {
            async initializeShowtimeSeats(trx, args) {
              const result = await seats.initializeShowtimeSeats(trx, args);
              return { sellableSeatCount: result.sellableSeatCount + 1 };
            },
          },
        },
      );
      await expect(inconsistent.publishShowtime(actor, draft.id)).rejects.toMatchObject({
        status: 409,
        code: 'SHOWTIME_NOT_SELLABLE',
      });
      expect(await db('showtime_seats')).toHaveLength(0);
      const row = await db('showtimes').where({ id: draft.id }).first();
      expect(row.status).toBe('draft');
      expect(row.sellable_seat_count).toBeNull();
    });

    it('handles final pricing FOR SHARE lock wait and guarded clock_timestamp() < start_at boundary cleanly (F01)', async () => {
      const draft = await service().createShowtime(actor, payload);
      const globalRule = await db('pricing_rules')
        .where({ scope_type: 'GLOBAL', status: 'ACTIVE' })
        .first();
      expect(globalRule).toBeDefined();

      const cinemaRuleId = randomUUID();
      await db('pricing_rules').insert({
        id: cinemaRuleId,
        name: 'F01 Cinema Rule',
        scope_type: 'CINEMA',
        scope_id: draft.cinemaId,
        seat_type_id: globalRule.seat_type_id,
        format: draft.format,
        price_vnd: 120000,
        priority: 100,
        status: 'INACTIVE',
      });

      await withShowtimeRace(db, async (race) => {
        const seatInitDone = race.gate(),
          blockerHeld = race.gate(),
          releaseBlocker = race.gate(),
          waitingOnPricing = race.gate();

        const activator = race.track(
          (async () => {
            await seatInitDone.promise;
            await db('pricing_rules').where({ id: cinemaRuleId }).update({ status: 'ACTIVE' });
            return db.transaction(async (trx) => {
              await trx('pricing_rules').where({ id: cinemaRuleId }).forUpdate().first();
              blockerHeld.resolve(await backendPid(trx));
              await releaseBlocker.promise;
            });
          })(),
        );

        let initCalls = 0;
        const publish = race.track(
          service(
            {},
            {
              seatSetAdapter: {
                async initializeShowtimeSeats(trx, args) {
                  initCalls++;
                  const res = await seats.initializeShowtimeSeats(trx, args);
                  seatInitDone.resolve();
                  await blockerHeld.promise;
                  waitingOnPricing.resolve(await backendPid(trx));
                  return res;
                },
              },
            },
          ).publishShowtime(actor, draft.id),
        );

        const blocker = await race.ready(blockerHeld, activator);
        const waiter = await race.ready(waitingOnPricing, publish);
        await race.blocked(blocker, waiter);
        releaseBlocker.resolve();
        await activator;

        const published = await publish;
        expect(initCalls).toBe(1);
        expect(published.status).toBe('on_sale');
        expect((await db('showtimes').where({ id: draft.id }).first()).status).toBe('on_sale');
        expect((await db('showtime_seats')).length).toBeGreaterThan(0);
      });

      // Guarded clock_timestamp() < start_at rejects publish even if draft was created in the future and start_at is now in the past.
      const pastDraft = await service().createShowtime(actor, {
        ...payload,
        startAt: '2029-06-21T12:00:00.000Z',
      });
      await db.raw(
        `WITH base AS (SELECT clock_timestamp() - interval '1 second' AS stamp)
         UPDATE showtimes
         SET start_at = stamp,
             end_at = stamp + interval '120 minutes',
             occupied_until_at = stamp + interval '135 minutes'
         FROM base
         WHERE id = ?`,
        [pastDraft.id],
      );
      await expect(service().publishShowtime(actor, pastDraft.id)).rejects.toMatchObject({
        status: 409,
        code: 'SHOWTIME_NOT_SELLABLE',
      });
      expect((await db('showtimes').where({ id: pastDraft.id }).first()).status).toBe('draft');
      expect(await db('showtime_seats').where({ showtime_id: pastDraft.id })).toHaveLength(0);
    });

    it('rejects publish and rolls back C12 when server clock crosses start_at during final pricing FOR SHARE wait (F01)', async () => {
      const draft = await service().createShowtime(actor, {
        ...payload,
        startAt: '2029-06-22T12:00:00.000Z',
      });
      const globalRule = await db('pricing_rules')
        .where({ scope_type: 'GLOBAL', status: 'ACTIVE' })
        .first();
      expect(globalRule).toBeDefined();

      // Set start_at 750ms in the future using a single CTE timestamp so duration/buffer constraints hold and publish starts legally in the future, then crosses start_at while blocked on pricing_rules.
      await db.raw(
        `WITH base AS (SELECT clock_timestamp() + interval '750 milliseconds' AS stamp)
         UPDATE showtimes
         SET start_at = stamp,
             end_at = stamp + interval '120 minutes',
             occupied_until_at = stamp + interval '135 minutes'
         FROM base
         WHERE id = ?`,
        [draft.id],
      );

      const cinemaRuleId = randomUUID();
      await db('pricing_rules').insert({
        id: cinemaRuleId,
        name: 'F01 Start Boundary Rule',
        scope_type: 'CINEMA',
        scope_id: draft.cinemaId,
        seat_type_id: globalRule.seat_type_id,
        format: draft.format,
        price_vnd: 120000,
        priority: 100,
        status: 'INACTIVE',
      });

      await withShowtimeRace(db, async (race) => {
        const seatInitDone = race.gate(),
          blockerHeld = race.gate(),
          releaseBlocker = race.gate(),
          waitingOnPricing = race.gate();
        let startedInFuture = false;

        const activator = race.track(
          (async () => {
            await seatInitDone.promise;
            await db('pricing_rules').where({ id: cinemaRuleId }).update({ status: 'ACTIVE' });
            return db.transaction(async (trx) => {
              await trx('pricing_rules').where({ id: cinemaRuleId }).forUpdate().first();
              blockerHeld.resolve(await backendPid(trx));
              await releaseBlocker.promise;
            });
          })(),
        );

        const publish = race.track(
          service(
            {},
            {
              seatSetAdapter: {
                async initializeShowtimeSeats(trx, args) {
                  const {
                    rows: [check],
                  } = await trx.raw(
                    'SELECT clock_timestamp() < start_at AS in_future FROM showtimes WHERE id = ?',
                    [draft.id],
                  );
                  startedInFuture = Boolean(check?.in_future);
                  const res = await seats.initializeShowtimeSeats(trx, args);
                  seatInitDone.resolve();
                  await blockerHeld.promise;
                  waitingOnPricing.resolve(await backendPid(trx));
                  return res;
                },
              },
            },
          ).publishShowtime(actor, draft.id),
        );

        const blocker = await race.ready(blockerHeld, activator);
        const waiter = await race.ready(waitingOnPricing, publish);
        await race.blocked(blocker, waiter);

        // Wait deterministically on PostgreSQL clock_timestamp() until start_at is crossed before releasing the pricing lock.
        let crossed = false;
        for (let i = 0; i < 200; i++) {
          const {
            rows: [row],
          } = await db.raw(
            'SELECT clock_timestamp() >= start_at AS crossed FROM showtimes WHERE id = ?',
            [draft.id],
          );
          if (row?.crossed) {
            crossed = true;
            break;
          }
          await new Promise((r) => setTimeout(r, 15));
        }
        expect(crossed).toBe(true);

        releaseBlocker.resolve();
        await activator;

        expect(startedInFuture).toBe(true);
        await expect(publish).rejects.toMatchObject({
          status: 409,
          code: 'SHOWTIME_NOT_SELLABLE',
        });
        const row = await db('showtimes').where({ id: draft.id }).first();
        expect(row.status).toBe('draft');
        expect(row.sellable_seat_count).toBeNull();
        expect(await db('showtime_seats').where({ showtime_id: draft.id })).toHaveLength(0);
      });
    });

    it('rejects publish and rolls back C12 when pricing_rules.valid_to expires during final pricing FOR SHARE wait (F01)', async () => {
      const draft = await service().createShowtime(actor, {
        ...payload,
        startAt: '2029-06-23T12:00:00.000Z',
      });
      const globalRule = await db('pricing_rules')
        .where({ scope_type: 'GLOBAL', status: 'ACTIVE' })
        .first();
      expect(globalRule).toBeDefined();

      const expiringRuleId = randomUUID();
      const {
        rows: [{ expiry }],
      } = await db.raw("SELECT (clock_timestamp() + interval '750 milliseconds')::text AS expiry");
      await db('pricing_rules')
        .where({ seat_type_id: globalRule.seat_type_id, status: 'ACTIVE' })
        .update({ valid_to: expiry });
      await db('pricing_rules').insert({
        id: expiringRuleId,
        name: 'F01 Expiring ValidTo Rule',
        scope_type: 'CINEMA',
        scope_id: draft.cinemaId,
        seat_type_id: globalRule.seat_type_id,
        format: draft.format,
        price_vnd: 120000,
        priority: 100,
        valid_to: expiry,
        status: 'INACTIVE',
      });

      await withShowtimeRace(db, async (race) => {
        const seatInitDone = race.gate(),
          blockerHeld = race.gate(),
          releaseBlocker = race.gate(),
          waitingOnPricing = race.gate();
        let validBeforeWait = false;

        const activator = race.track(
          (async () => {
            await seatInitDone.promise;
            await db('pricing_rules').where({ id: expiringRuleId }).update({ status: 'ACTIVE' });
            return db.transaction(async (trx) => {
              await trx('pricing_rules').where({ id: expiringRuleId }).forUpdate().first();
              blockerHeld.resolve(await backendPid(trx));
              await releaseBlocker.promise;
            });
          })(),
        );

        const publish = race.track(
          service(
            {},
            {
              seatSetAdapter: {
                async initializeShowtimeSeats(trx, args) {
                  const res = await seats.initializeShowtimeSeats(trx, args);
                  seatInitDone.resolve();
                  await blockerHeld.promise;
                  const {
                    rows: [check],
                  } = await trx.raw(
                    'SELECT clock_timestamp() < valid_to AS still_valid FROM pricing_rules WHERE id = ?',
                    [expiringRuleId],
                  );
                  validBeforeWait = Boolean(check?.still_valid);
                  waitingOnPricing.resolve(await backendPid(trx));
                  return res;
                },
              },
            },
          ).publishShowtime(actor, draft.id),
        );

        const blocker = await race.ready(blockerHeld, activator);
        const waiter = await race.ready(waitingOnPricing, publish);
        await race.blocked(blocker, waiter);

        // Wait deterministically on PostgreSQL clock_timestamp() until valid_to is crossed before releasing the pricing lock.
        let expired = false;
        for (let i = 0; i < 200; i++) {
          const {
            rows: [row],
          } = await db.raw(
            'SELECT clock_timestamp() >= valid_to AS expired FROM pricing_rules WHERE id = ?',
            [expiringRuleId],
          );
          if (row?.expired) {
            expired = true;
            break;
          }
          await new Promise((r) => setTimeout(r, 15));
        }
        expect(expired).toBe(true);

        releaseBlocker.resolve();
        await activator;

        expect(validBeforeWait).toBe(true);
        await expect(publish).rejects.toMatchObject({
          status: 409,
          code: 'SHOWTIME_NOT_SELLABLE',
        });
        const row = await db('showtimes').where({ id: draft.id }).first();
        expect(row.status).toBe('draft');
        expect(row.sellable_seat_count).toBeNull();
        expect(await db('showtime_seats').where({ showtime_id: draft.id })).toHaveLength(0);
      });
    });

    it('drains tasks and releases gates when an assertion or readiness query fails', async () => {
      let settled = false;
      await expect(
        withShowtimeRace(db, async (race) => {
          const held = race.gate(),
            release = race.gate();
          const task = race.track(
            db
              .transaction(async (trx) => {
                await trx('rooms').where({ id: payload.roomId }).forUpdate().first();
                held.resolve();
                await release.promise;
              })
              .finally(() => {
                settled = true;
              }),
          );
          await race.ready(held, task);
          throw new Error('injected assertion failure');
        }),
      ).rejects.toThrow('injected assertion failure');
      expect(settled).toBe(true);
      await expect(
        withShowtimeRace(db, async (race) => {
          const ready = race.gate();
          const task = race.track(
            db.transaction((trx) => trx.raw('select missing_fixture_column')),
          );
          await race.ready(ready, task);
        }),
      ).rejects.toThrow();
      expect((await db.raw('select 1 as alive')).rows[0].alive).toBe(1);
    });
  },
);
