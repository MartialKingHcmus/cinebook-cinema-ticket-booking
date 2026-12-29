import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seed } from '../src/db/seeds/08_tv3_ui_demo_catalogue.js';
import { SHOWTIME_IDS } from '../src/db/seeds/06_tv3_showtime.js';
import { openIsolatedTestDatabase } from './support/postgres-test-database.js';

const movies = JSON.parse(
  readFileSync(new URL('../src/db/fixtures/ui-demo-catalogue.json', import.meta.url), 'utf8'),
);
const migrationDir = fileURLToPath(new URL('../src/db/migrations', import.meta.url));
const seedDir = fileURLToPath(new URL('../src/db/seeds', import.meta.url));

it('keeps a stable demo catalogue and performs no database writes in production', async () => {
  expect(movies).toHaveLength(40);
  expect(movies.filter((movie) => movie.backdropUrl)).toHaveLength(31);
  expect(new Set(movies.map((movie) => movie.id)).size).toBe(40);
  expect(movies.filter((movie) => movie.status === 'now_showing')).toHaveLength(22);
  expect(movies.filter((movie) => movie.status === 'coming_soon')).toHaveLength(18);
  expect(
    movies
      .filter((movie) => !movie.durationMinutes)
      .every((movie) => movie.status === 'coming_soon'),
  ).toBe(true);
  await expect(
    seed(
      {
        transaction() {
          throw Error('production write');
        },
      },
      { NODE_ENV: 'production' },
    ),
  ).resolves.toBeUndefined();
});

describe.skipIf(!process.env.CORE_TEST_DATABASE_URL && !process.env.CI)(
  'UI demo catalogue in the standard Core seed workflow',
  () => {
    let context, db;
    const previousPassword = process.env.CORE_SEED_DEMO_PASSWORD;
    beforeAll(async () => {
      process.env.CORE_SEED_DEMO_PASSWORD = 'test-only-catalogue-seed-password';
      context = await openIsolatedTestDatabase({
        envName: 'CORE_TEST_DATABASE_URL',
        expectedDatabase: 'cinebook_core_test',
        schemaPrefix: 'tv3_ui_seed_',
        requiredExtension: 'btree_gist',
      });
      ({ db } = await context.createSchema());
      await db.migrate.latest({ directory: migrationDir, extension: 'js' });
    }, 180000);
    afterAll(async () => {
      if (previousPassword === undefined) delete process.env.CORE_SEED_DEMO_PASSWORD;
      else process.env.CORE_SEED_DEMO_PASSWORD = previousPassword;
      await context?.close();
    }, 30000);
    it('runs all seeds twice, preserves legacy fixture IDs and seat state, and supports each format', async () => {
      const cfg = { directory: seedDir, extension: 'js' };
      await db.seed.run(cfg);
      const counts = async () =>
        Promise.all(
          ['movies', 'genres', 'showtimes', 'showtime_seats'].map(async (table) =>
            Number((await db(table).count('* as n').first()).n),
          ),
        );
      const first = await counts();
      const artworkFixtures = movies.filter((movie) => movie.backdropUrl);
      const persistedArtwork = await db('movies')
        .whereIn(
          'id',
          movies.map((movie) => movie.id),
        )
        .select('id', 'backdrop_url');
      expect(new Map(persistedArtwork.map((movie) => [movie.id, movie.backdrop_url]))).toEqual(
        new Map(movies.map((movie) => [movie.id, movie.backdropUrl ?? null])),
      );
      const [missingArtwork, customArtwork, renamedMovie] = artworkFixtures;
      await db('movies').where('id', missingArtwork.id).update({ backdrop_url: null });
      const customUrl = 'https://example.com/admin-edited-backdrop.jpg';
      await db('movies').where('id', customArtwork.id).update({ backdrop_url: customUrl });
      await db('movies')
        .where('id', renamedMovie.id)
        .update({ title: 'Admin-renamed movie', backdrop_url: null });
      expect(first[0]).toBe(52);
      expect(first[2]).toBe(30);
      const added = await db('showtimes')
        .whereIn(
          'movie_id',
          movies.map((movie) => movie.id),
        )
        .select('id', 'format');
      expect(added).toHaveLength(22);
      expect(new Set(added.map((showtime) => showtime.format))).toEqual(
        new Set(['2D', '3D', 'IMAX']),
      );
      expect(
        await db('showtimes').where('id', SHOWTIME_IDS.NT_2D_DAY2_DRAFT).first(),
      ).toMatchObject({ status: 'draft' });
      const seat = await db('showtime_seats')
        .where('showtime_id', added[0].id)
        .where('status', 'AVAILABLE')
        .first();
      await db('showtime_seats')
        .where({ showtime_id: seat.showtime_id, seat_id: seat.seat_id })
        .update({ status: 'BLOCKED' });
      await db.seed.run(cfg);
      expect(await counts()).toEqual(first);
      expect(await db('movies').where('id', missingArtwork.id).first()).toMatchObject({
        backdrop_url: missingArtwork.backdropUrl,
      });
      expect(await db('movies').where('id', customArtwork.id).first()).toMatchObject({
        backdrop_url: customUrl,
      });
      expect(await db('movies').where('id', renamedMovie.id).first()).toMatchObject({
        title: 'Admin-renamed movie',
        backdrop_url: null,
      });
      expect(
        await db('showtime_seats')
          .where({ showtime_id: seat.showtime_id, seat_id: seat.seat_id })
          .first(),
      ).toMatchObject({ status: 'BLOCKED' });
    }, 180000);
  },
);
