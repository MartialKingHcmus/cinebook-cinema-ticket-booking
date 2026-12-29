import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DEMO_USERS } from '../services/core-service/src/db/fixtures/auth-demo.js';
import { seed as seed01 } from '../services/core-service/src/db/seeds/01_tv1_roles_and_demo_users.js';
import {
  CINEMA_IDS,
  CLUSTER_IDS,
  seats as BASE_SEATS,
  seed as seed02,
} from '../services/core-service/src/db/seeds/02_tv2_cinema_room_seat.js';
import { seed as seed03 } from '../services/core-service/src/db/seeds/03_tv1_demo_cluster_assignments.js';
import {
  combos as BASE_COMBOS,
  pricingRules as BASE_PRICING_RULES,
  seed as seed04,
} from '../services/core-service/src/db/seeds/04_tv2_pricing_combo.js';
import { seed as seed05 } from '../services/core-service/src/db/seeds/05_tv3_movie_genre.js';
import {
  showtimes as BASE_SHOWTIMES,
  seed as seed06,
} from '../services/core-service/src/db/seeds/06_tv3_showtime.js';
import {
  ON_SALE_DEMO_SHOWTIMES,
  ON_SALE_DEMO_SHOWTIME_IDS,
  buildShowtimeSeatSeedRows,
  seed as seed07,
} from '../services/core-service/src/db/seeds/07_tv4_showtime_seats.js';
import { seed as seed08 } from '../services/core-service/src/db/seeds/08_tv3_ui_demo_catalogue.js';
import { openIsolatedTestDatabase } from '../services/core-service/tests/support/postgres-test-database.js';
import {
  assertCompleteBaseFixtures,
  findLegacySeedMovieIds,
  isLegacySeedMovie,
  layout,
  LEGACY_SEED_MOVIES,
  legacyRooms,
  UI_DEMO_MOVIE_IDS,
  UI_DEMO_SHOWTIME_FIXTURES,
  verifyRetainedLegacyShowtimes,
} from './manager-demo-layout.mjs';

const UI_DEMO_CATALOGUE = JSON.parse(
  readFileSync(
    new URL('../services/core-service/src/db/fixtures/ui-demo-catalogue.json', import.meta.url),
    'utf8',
  ),
);

function createFakeKnex(tables) {
  const resolveTable = (name) => name.split(/\s+as\s+/i)[0];
  return (tableName) => {
    const baseName = resolveTable(tableName);
    let rows = (tables[baseName] ?? []).map((row) => ({ ...row }));
    const query = {
      join(otherSpec, leftCol, rightCol) {
        const otherName = resolveTable(otherSpec);
        const leftField = leftCol.split('.').pop();
        const rightField = rightCol.split('.').pop();
        const otherRows = tables[otherName] ?? [];
        const joined = [];
        for (const row of rows) {
          for (const other of otherRows) {
            if (other[leftField] === row[rightField] || row[leftField] === other[rightField]) {
              joined.push({ ...other, ...row });
            }
          }
        }
        rows = joined;
        return query;
      },
      where(cond) {
        rows = rows.filter((row) =>
          Object.entries(cond).every(([key, value]) => row[key.split('.').pop()] === value),
        );
        return query;
      },
      whereIn(cols, values) {
        if (Array.isArray(cols)) {
          const keys = cols.map((c) => c.split('.').pop());
          const tupleSet = new Set(values.map((tuple) => tuple.join('\u0000')));
          rows = rows.filter((row) => tupleSet.has(keys.map((k) => row[k]).join('\u0000')));
        } else {
          const key = cols.split('.').pop();
          const set = new Set(values);
          rows = rows.filter((row) => set.has(row[key]));
        }
        return query;
      },
      async select() {
        return rows;
      },
    };
    return query;
  };
}

function buildCompleteSeedTables() {
  const uiShowtimes = UI_DEMO_SHOWTIME_FIXTURES.map((item) => ({
    ...item,
    status: 'on_sale',
  }));
  return {
    users: Object.values(DEMO_USERS).map((u) => ({ ...u, status: 'ACTIVE' })),
    user_cluster_assignments: [
      {
        user_id: DEMO_USERS.manager.id,
        cluster_id: CLUSTER_IDS.HCM_CENTRAL,
        assignment_role: 'manager',
        active: true,
      },
      {
        user_id: DEMO_USERS.staff.id,
        cluster_id: CLUSTER_IDS.HCM_CENTRAL,
        assignment_role: 'staff',
        active: true,
      },
    ],
    cinema_clusters: [{ id: CLUSTER_IDS.HCM_CENTRAL }, { id: CLUSTER_IDS.HN_CENTRAL }],
    cinemas: [{ id: CINEMA_IDS.NGUYEN_TRAI }, { id: CINEMA_IDS.HOAN_KIEM }],
    rooms: legacyRooms.map((id) => ({ id })),
    seats: BASE_SEATS.map((s) => ({ ...s })),
    pricing_rules: BASE_PRICING_RULES.map((r) => ({ ...r })),
    combos: BASE_COMBOS.map((c) => ({ ...c })),
    genres: Array.from({ length: 8 }, (_, i) => ({
      id: `20000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
    })),
    movies: [
      ...LEGACY_SEED_MOVIES.map(([id, slug], index) => ({
        id,
        slug,
        poster_url: `/images/posters/poster-${index === 0 ? 'demo' : slug}.svg`,
        duration_minutes: 100,
      })),
      ...UI_DEMO_CATALOGUE.map((movie) => ({
        id: movie.id,
        slug: movie.title,
        poster_url: movie.posterUrl,
        duration_minutes: movie.durationMinutes || 100,
      })),
    ],
    showtimes: [...BASE_SHOWTIMES.map((s) => ({ ...s })), ...uiShowtimes],
    showtime_seats: [
      ...buildShowtimeSeatSeedRows(ON_SALE_DEMO_SHOWTIMES, BASE_SEATS),
      ...buildShowtimeSeatSeedRows(uiShowtimes, BASE_SEATS),
    ],
  };
}

for (const [i, expected] of [160, 96, 108, 56].entries()) {
  test('Complete layout with ' + expected + ' physical seats', () => {
    const { seats, width, height } = layout(legacyRooms[i] ?? 'standard');
    assert.equal(seats.length, expected);
    assert.equal(new Set(seats.map((s) => s.seat_code)).size, expected);
    assert.equal(new Set(seats.map((s) => s.position_y * width + s.position_x)).size, expected);
    assert.deepEqual(new Set(seats.map((s) => s.type)), new Set(['NORMAL', 'VIP', 'COUPLE']));
    const pairs = new Map();
    for (const s of seats) {
      if (s.position_y !== height - 1) {
        assert.equal(s.seat_group_id, null);
        continue;
      }
      assert.equal(s.type, 'COUPLE');
      assert(s.seat_group_id);
      if (!pairs.has(s.seat_group_id)) pairs.set(s.seat_group_id, []);
      pairs.get(s.seat_group_id).push(s.position_x);
    }
    assert.equal(pairs.size, width / 2);
    for (const pair of pairs.values()) {
      assert.equal(pair.length, 2);
      assert.equal(pair[1], pair[0] + 1);
      assert.notEqual(pair[1], width / 2);
    }
  });
}

test('Detects all 12 legacy seed movies for both old example.com URLs and current SVG posters', () => {
  assert.equal(LEGACY_SEED_MOVIES.length, 12);
  for (const [index, [id, slug]] of LEGACY_SEED_MOVIES.entries()) {
    assert.equal(
      isLegacySeedMovie({ id, slug, poster_url: `https://example.com/cinebook/${slug}.jpg` }),
      true,
    );
    const svgPoster = `/images/posters/poster-${index === 0 ? 'demo' : slug}.svg`;
    assert.equal(isLegacySeedMovie({ id, slug, poster_url: svgPoster }), true);
    assert.equal(
      isLegacySeedMovie({
        id,
        slug,
        poster_url: 'https://cdn.moveek.com/storage/media/cache/hero_poster/real.webp',
      }),
      false,
    );
    assert.equal(isLegacySeedMovie({ id, slug: `${slug}-edited`, poster_url: svgPoster }), false);
    assert.equal(
      isLegacySeedMovie({
        id: '99999999-0000-4000-8000-000000000001',
        slug,
        poster_url: svgPoster,
      }),
      false,
    );
  }

  for (const movie of UI_DEMO_CATALOGUE) {
    assert.equal(
      isLegacySeedMovie({ id: movie.id, slug: movie.title, poster_url: movie.posterUrl }),
      false,
    );
  }
});

test('Passwordless base-fixture guard passes on complete 01..08 DB and fails before mutation on partial seed 06/07/08', async () => {
  // Complete 01..08 DB passes without CORE_SEED_DEMO_PASSWORD
  const completeTables = buildCompleteSeedTables();
  await assert.doesNotReject(() => assertCompleteBaseFixtures(createFakeKnex(completeTables)));

  // Partial DB missing 1 showtime from seed 06 must fail before any update/delete
  const missingOneShowtime = buildCompleteSeedTables();
  missingOneShowtime.showtimes = missingOneShowtime.showtimes.filter(
    (s) => s.id !== BASE_SHOWTIMES[7].id,
  );
  await assert.rejects(
    () => assertCompleteBaseFixtures(createFakeKnex(missingOneShowtime)),
    /seed 06/i,
  );

  // Partial DB missing all 8 showtimes from seed 06 must fail
  const missingAllSeed06 = buildCompleteSeedTables();
  const baseShowtimeIdSet = new Set(BASE_SHOWTIMES.map((s) => s.id));
  missingAllSeed06.showtimes = missingAllSeed06.showtimes.filter(
    (s) => !baseShowtimeIdSet.has(s.id),
  );
  await assert.rejects(
    () => assertCompleteBaseFixtures(createFakeKnex(missingAllSeed06)),
    /seed 06/i,
  );

  // Partial DB missing a seed 07 showtime_seats snapshot must fail
  const missingSeed07Seat = buildCompleteSeedTables();
  const droppedIndex = missingSeed07Seat.showtime_seats.findIndex((row) =>
    ON_SALE_DEMO_SHOWTIME_IDS.includes(row.showtime_id),
  );
  assert.ok(droppedIndex >= 0);
  missingSeed07Seat.showtime_seats.splice(droppedIndex, 1);
  await assert.rejects(
    () => assertCompleteBaseFixtures(createFakeKnex(missingSeed07Seat)),
    /seed 07/i,
  );

  // Partial DB missing a seed 08 UI demo catalogue movie must fail
  const missingSeed08Movie = buildCompleteSeedTables();
  missingSeed08Movie.movies = missingSeed08Movie.movies.filter(
    (m) => m.id !== UI_DEMO_MOVIE_IDS[0],
  );
  await assert.rejects(
    () => assertCompleteBaseFixtures(createFakeKnex(missingSeed08Movie)),
    /seed 08/i,
  );
});

test('Post-seed verifyRetainedLegacyShowtimes enforces all 8 seed-06 IDs remapped without data loss', async () => {
  const realMovie = {
    id: UI_DEMO_CATALOGUE[0].id,
    slug: 'real-moveek-movie',
    duration_minutes: 110,
    poster_url: 'https://cdn.moveek.com/storage/media/cache/hero_poster/real.webp',
  };
  const remappedShowtimes = BASE_SHOWTIMES.map((fixture) => {
    const startMs = Date.parse(fixture.start_at);
    const endMs = startMs + realMovie.duration_minutes * 60_000;
    return {
      ...fixture,
      movie_id: realMovie.id,
      end_at: new Date(endMs).toISOString(),
      occupied_until_at: new Date(endMs + 15 * 60_000).toISOString(),
    };
  });
  const baseSeatSnapshots = buildShowtimeSeatSeedRows(ON_SALE_DEMO_SHOWTIMES, BASE_SEATS);

  // Valid remapped state passes
  await assert.doesNotReject(() =>
    verifyRetainedLegacyShowtimes(
      createFakeKnex({
        movies: [realMovie],
        showtimes: remappedShowtimes,
        showtime_seats: baseSeatSnapshots,
      }),
    ),
  );

  // Missing 1 of the 8 original showtime IDs fails
  await assert.rejects(
    () =>
      verifyRetainedLegacyShowtimes(
        createFakeKnex({
          movies: [realMovie],
          showtimes: remappedShowtimes.slice(0, 7),
          showtime_seats: baseSeatSnapshots,
        }),
      ),
    /Expected all 8 original seed-06 showtime IDs/,
  );

  // Any showtime still pointing to a legacy movie ID fails
  const legacyMovie = {
    id: LEGACY_SEED_MOVIES[0][0],
    slug: LEGACY_SEED_MOVIES[0][1],
    duration_minutes: 120,
    poster_url: '/images/posters/poster-demo.svg',
  };
  await assert.rejects(
    () =>
      verifyRetainedLegacyShowtimes(
        createFakeKnex({
          movies: [realMovie, legacyMovie],
          showtimes: [
            { ...remappedShowtimes[0], movie_id: legacyMovie.id },
            ...remappedShowtimes.slice(1),
          ],
          showtime_seats: baseSeatSnapshots,
        }),
      ),
    /still references legacy movie/,
  );

  // Missing showtime_seats snapshot for an on_sale seed-06 showtime fails
  await assert.rejects(
    () =>
      verifyRetainedLegacyShowtimes(
        createFakeKnex({
          movies: [realMovie],
          showtimes: remappedShowtimes,
          showtime_seats: baseSeatSnapshots.filter(
            (row) => row.showtime_id !== ON_SALE_DEMO_SHOWTIME_IDS[0],
          ),
        }),
      ),
    /has no showtime_seats snapshot/,
  );
});

const pgTestConfigured = Boolean(process.env.CORE_TEST_DATABASE_URL || process.env.CI);

test(
  'PG17 integration: partial DB missing seed 06/07 fails before updates and complete 01..08 DB passes without password',
  { skip: !pgTestConfigured },
  async () => {
    const migrationDir = fileURLToPath(
      new URL('../services/core-service/src/db/migrations', import.meta.url),
    );
    const context = await openIsolatedTestDatabase({
      envName: 'CORE_TEST_DATABASE_URL',
      expectedDatabase: 'cinebook_core_test',
      schemaPrefix: 'manager_demo_guard_',
      requiredExtension: 'btree_gist',
    });
    const prevPassword = process.env.CORE_SEED_DEMO_PASSWORD;
    const prevNodeEnv = process.env.NODE_ENV;
    try {
      const { db } = await context.createSchema();
      await db.migrate.latest({ directory: migrationDir, extension: 'js' });
      const seedEnv = {
        NODE_ENV: 'test',
        CORE_SEED_DEMO_PASSWORD: 'IsolatedPg17TestPassword!2026',
      };
      process.env.NODE_ENV = 'test';
      process.env.CORE_SEED_DEMO_PASSWORD = seedEnv.CORE_SEED_DEMO_PASSWORD;

      // Partial DB: only seeds 01..05 (missing seed 06 showtimes and seed 07 showtime_seats)
      await seed01(db);
      await seed02(db);
      await seed03(db);
      await seed04(db);
      await seed05(db);
      delete process.env.CORE_SEED_DEMO_PASSWORD;
      await assert.rejects(() => assertCompleteBaseFixtures(db), /seed 06/i);
      assert.equal((await findLegacySeedMovieIds(db)).length, 12);

      // Partial DB: seeds 01..06 (still missing seed 07 showtime_seats)
      process.env.CORE_SEED_DEMO_PASSWORD = seedEnv.CORE_SEED_DEMO_PASSWORD;
      await seed06(db, seedEnv);
      delete process.env.CORE_SEED_DEMO_PASSWORD;
      await assert.rejects(() => assertCompleteBaseFixtures(db), /seed 07/i);
      assert.equal((await findLegacySeedMovieIds(db)).length, 12);

      // Complete DB: seeds 01..08 present -> passes without CORE_SEED_DEMO_PASSWORD
      process.env.CORE_SEED_DEMO_PASSWORD = seedEnv.CORE_SEED_DEMO_PASSWORD;
      await seed07(db, seedEnv);
      await seed08(db, seedEnv);
      delete process.env.CORE_SEED_DEMO_PASSWORD;
      await assert.doesNotReject(() => assertCompleteBaseFixtures(db));
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevPassword === undefined) delete process.env.CORE_SEED_DEMO_PASSWORD;
      else process.env.CORE_SEED_DEMO_PASSWORD = prevPassword;
      await context.close();
    }
  },
);
