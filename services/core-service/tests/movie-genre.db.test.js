import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import knex from 'knex';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as catalog from '../src/db/migrations/202612140009_create_movies_and_genres.js';
import * as links from '../src/db/migrations/202612140010_create_movie_genres.js';
import { seed } from '../src/db/seeds/05_tv3_movie_genre.js';

const movie = {
  id: randomUUID(),
  title: 'Phim thử',
  slug: 'phim-thu',
  duration_minutes: 90,
  status: 'hidden',
};
const genre = { id: randomUUID(), name: 'Hành động', slug: 'hanh-dong' };
const pair = { movie_id: movie.id, genre_id: genre.id };
const docker = (...args) =>
  execFileSync('docker', args, { encoding: 'utf8', windowsHide: true }).trim();

describe.skipIf(!process.env.CI && process.env.TV3_DB_TEST !== '1')('TV3 PostgreSQL 17', () => {
  let container, db, trx;
  beforeAll(async () => {
    const password = randomUUID();
    container = execFileSync(
      'docker',
      [
        'run',
        '--rm',
        '-d',
        '--tmpfs',
        '/var/lib/postgresql/data',
        '-e',
        'POSTGRES_PASSWORD',
        '-p',
        '127.0.0.1::5432',
        'postgres:17-alpine',
      ],
      { encoding: 'utf8', windowsHide: true, env: { ...process.env, POSTGRES_PASSWORD: password } },
    ).trim();
    const port = Number(docker('port', container, '5432/tcp').split(':').pop());
    if (!port) throw new Error('Missing local PostgreSQL port');
    db = knex({
      client: 'pg',
      connection: {
        host: '127.0.0.1',
        port,
        user: 'postgres',
        password,
        database: 'postgres',
        connectionTimeoutMillis: 2000,
      },
    });
    for (let i = 0; ; i++) {
      try {
        await db.raw('select 1');
        break;
      } catch (err) {
        if (i >= 40) throw err;
        await delay(500);
      }
    }
    await catalog.up(db);
    await links.up(db);
  }, 180000);
  afterAll(async () => {
    try {
      await db?.destroy();
    } finally {
      if (container) docker('stop', '-t', '2', container);
    }
  }, 30000);

  it('seeds, rolls back C10 then C09 and rebuilds from empty', async () => {
    await seed(db);
    await links.down(db);
    await catalog.down(db);
    for (const table of ['movies', 'genres', 'movie_genres'])
      expect(await db.schema.hasTable(table)).toBe(false);
    await catalog.up(db);
    await links.up(db);
    await db.transaction(async (tx) => {
      await seed(tx);
      expect(await tx('movies')).toHaveLength(12);
      await tx.rollback();
    });
  });

  describe('catalog constraints and fixtures', () => {
    beforeEach(async () => {
      trx = await db.transaction();
    });
    afterEach(async () => {
      await trx.rollback();
    });

    it('preserves UUIDs, calendar dates, array and timestamp defaults and allows repeated titles', async () => {
      const [row] = await trx('movies').insert(movie).returning('*');
      expect(row).toMatchObject({
        id: movie.id,
        cast_names: [],
        release_date: null,
        created_at: expect.any(Date),
        updated_at: row.created_at,
      });
      await trx('movies').insert({ ...movie, id: randomUUID(), slug: 'phim-khac' });
      const columns = await trx('movies').columnInfo();
      expect(columns.id.type).toBe('uuid');
      expect(columns.release_date.type).toBe('date');
      expect(columns.created_at.type).toBe('timestamp with time zone');
      expect(columns.cast_names.nullable).toBe(false);
    });

    it.each([
      [{ title: '   ' }, 'ck_movies_title'],
      [{ duration_minutes: 0 }, 'ck_movies_duration'],
      [{ duration_minutes: -1 }, 'ck_movies_duration'],
      [{ status: 'draft' }, 'ck_movies_status'],
      [{ slug: '' }, 'ck_movies_slug'],
      [{ slug: 'UPPER' }, 'ck_movies_slug'],
      [{ slug: ' spaced ' }, 'ck_movies_slug'],
    ])('rejects invalid movie %j', async (fields, constraint) => {
      await expect(trx('movies').insert({ ...movie, ...fields })).rejects.toMatchObject({
        code: '23514',
        constraint,
      });
    });
    it.each([
      'id',
      'title',
      'slug',
      'duration_minutes',
      'status',
      'cast_names',
      'created_at',
      'updated_at',
    ])('requires movies.%s', async (column) => {
      await expect(trx('movies').insert({ ...movie, [column]: null })).rejects.toMatchObject({
        code: '23502',
        column,
      });
    });
    it.each([
      [{ name: '  ' }, 'ck_genres_name'],
      [{ slug: 'Upper' }, 'ck_genres_slug'],
      [{ slug: ' ' }, 'ck_genres_slug'],
    ])('rejects invalid genre %j', async (fields, constraint) => {
      await expect(trx('genres').insert({ ...genre, ...fields })).rejects.toMatchObject({
        code: '23514',
        constraint,
      });
    });
    it.each([
      ['movies', movie, { slug: 'khac' }, 'pk_movies'],
      ['movies', movie, { id: randomUUID() }, 'uq_movies_slug'],
      ['genres', genre, { name: 'Khác', slug: 'khac' }, 'pk_genres'],
      ['genres', genre, { id: randomUUID(), name: 'Khác' }, 'uq_genres_slug'],
      [
        'genres',
        genre,
        { id: randomUUID(), name: '  hành động ', slug: 'khac' },
        'uq_genres_name_normalized',
      ],
    ])('enforces uniqueness in %s (%j, %j)', async (table, row, fields, constraint) => {
      await trx(table).insert(row);
      await expect(trx(table).insert({ ...row, ...fields })).rejects.toMatchObject({
        code: '23505',
        constraint,
      });
    });

    it('rejects duplicate pairs', async () => {
      await trx('movies').insert(movie);
      await trx('genres').insert(genre);
      await trx('movie_genres').insert(pair);
      await expect(trx('movie_genres').insert(pair)).rejects.toMatchObject({
        code: '23505',
        constraint: 'pk_movie_genres',
      });
    });
    it.each([
      ['movies', 'movie'],
      ['genres', 'genre'],
    ])('protects %s references and rolls back partial assignment', async (table, key) => {
      await trx('movies').insert(movie);
      await trx('genres').insert(genre);
      const error = { code: '23503', constraint: 'fk_movie_genres_' + key };
      await expect(
        trx.transaction(async (tx) => {
          await tx('movie_genres').insert(pair);
          await tx('movie_genres').insert({ ...pair, [key + '_id']: randomUUID() });
        }),
      ).rejects.toMatchObject(error);
      expect(await trx('movie_genres')).toEqual([]);
      await trx('movie_genres').insert(pair);
      await expect(trx(table).del()).rejects.toMatchObject(error);
    });
    it('seeds twice without replacing unrelated rows or duplicating links', async () => {
      await trx('movies').insert(movie);
      await seed(trx);
      await seed(trx);
      expect(await trx('movies').where({ id: movie.id }).first()).toMatchObject(movie);
      expect(await trx('genres')).toHaveLength(8);
      const rows = await trx('movies').whereNot({ id: movie.id });
      expect(rows).toHaveLength(12);
      expect(rows.filter((r) => r.status === 'now_showing')).toHaveLength(6);
      expect(rows.filter((r) => r.status === 'coming_soon')).toHaveLength(4);
      expect(rows.filter((r) => r.status === 'hidden')).toHaveLength(2);
      const assignments = await trx('movie_genres');
      expect(assignments).toHaveLength(22);
      for (const row of rows)
        expect([1, 2, 3]).toContain(assignments.filter((a) => a.movie_id === row.id).length);
    });
    it('rolls back the whole seed on a reused fixture UUID', async () => {
      await trx('movies').insert({ ...movie, id: '10000000-0000-4000-8000-000000000001' });
      await expect(seed(trx)).rejects.toThrow('TV3 fixture ID conflict in movies');
      expect(await trx('genres')).toEqual([]);
      expect(await trx('movies')).toHaveLength(1);
    });
  });
});
