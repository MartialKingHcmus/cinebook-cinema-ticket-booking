import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DEMO_USERS } from '../services/core-service/src/db/fixtures/auth-demo.js';
import {
  CINEMA_IDS,
  CLUSTER_IDS,
  ROOM_IDS,
  seats as BASE_SEATS,
} from '../services/core-service/src/db/seeds/02_tv2_cinema_room_seat.js';
import {
  combos as BASE_COMBOS,
  pricingRules as BASE_PRICING_RULES,
} from '../services/core-service/src/db/seeds/04_tv2_pricing_combo.js';
import { showtimes as BASE_SHOWTIMES } from '../services/core-service/src/db/seeds/06_tv3_showtime.js';
import {
  ON_SALE_DEMO_SHOWTIMES,
  ON_SALE_DEMO_SHOWTIME_IDS,
  buildShowtimeSeatSeedRows,
} from '../services/core-service/src/db/seeds/07_tv4_showtime_seats.js';

export const legacyRooms = ['1', '2', '3'].map((n) => '40000000-0000-4000-8000-00000000000' + n);

// Exact (id, slug) fixtures from services/core-service/src/db/seeds/05_tv3_movie_genre.js.
export const LEGACY_SEED_MOVIES = Object.freeze([
  ['10000000-0000-4000-8000-000000000001', 'chuyen-tau-cuoi-cung'],
  ['10000000-0000-4000-8000-000000000002', 'mua-gio-qua-san'],
  ['10000000-0000-4000-8000-000000000003', 'hem-nho-nhieu-chuyen'],
  ['10000000-0000-4000-8000-000000000004', 'canh-buom-giay'],
  ['10000000-0000-4000-8000-000000000005', 'tin-hieu-tu-bien'],
  ['10000000-0000-4000-8000-000000000006', 'ban-do-dem'],
  ['10000000-0000-4000-8000-000000000007', 'chuyen-tau-mua-xuan'],
  ['10000000-0000-4000-8000-000000000008', 'dao-may'],
  ['10000000-0000-4000-8000-000000000009', 'vung-sang-thu-hai'],
  ['10000000-0000-4000-8000-000000000010', 'la-thu-khong-ten'],
  ['10000000-0000-4000-8000-000000000011', 'goc-pho-cu'],
  ['10000000-0000-4000-8000-000000000012', 'mat-ma-suong-mu'],
]);

const LEGACY_SLUG_BY_ID = new Map(LEGACY_SEED_MOVIES);
const LEGACY_MOVIE_ID_SET = new Set(LEGACY_SEED_MOVIES.map(([id]) => id));
const BASE_GENRE_IDS = Array.from(
  { length: 8 },
  (_, i) => `20000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
);
const UI_DEMO_CATALOGUE = JSON.parse(
  readFileSync(
    new URL('../services/core-service/src/db/fixtures/ui-demo-catalogue.json', import.meta.url),
    'utf8',
  ),
);
const UI_DEMO_ROOM_IDS = [ROOM_IDS.NT_IMAX_01, ROOM_IDS.NT_2D_02, ROOM_IDS.HK_3D_01];

function stableUiDemoId(key) {
  const s = createHash('sha256')
    .update(`cinebook-medicine-preview:${key}`)
    .digest('hex')
    .slice(0, 32);
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-4${s.slice(13, 16)}-8${s.slice(17, 20)}-${s.slice(20)}`;
}

export const UI_DEMO_MOVIE_IDS = Object.freeze(UI_DEMO_CATALOGUE.map((movie) => movie.id));
export const UI_DEMO_SHOWTIME_FIXTURES = Object.freeze(
  UI_DEMO_CATALOGUE.filter((movie) => movie.status === 'now_showing' && movie.durationMinutes).map(
    (movie, index) => ({
      id: stableUiDemoId(`showtime:${movie.id}`),
      movie_id: movie.id,
      room_id: UI_DEMO_ROOM_IDS[index % UI_DEMO_ROOM_IDS.length],
    }),
  ),
);

export function isLegacySeedPosterUrl(posterUrl, slug) {
  if (typeof posterUrl !== 'string' || !posterUrl) return false;
  if (posterUrl.startsWith('https://example.com/cinebook/')) return true;
  if (posterUrl === `/images/posters/poster-${slug}.svg`) return true;
  if (slug === 'chuyen-tau-cuoi-cung' && posterUrl === '/images/posters/poster-demo.svg') {
    return true;
  }
  return false;
}

export function isLegacySeedMovie(movie) {
  if (!movie || typeof movie.id !== 'string' || typeof movie.slug !== 'string') return false;
  const expectedSlug = LEGACY_SLUG_BY_ID.get(movie.id.toLowerCase());
  if (!expectedSlug || movie.slug !== expectedSlug) return false;
  return isLegacySeedPosterUrl(movie.poster_url, movie.slug);
}

export async function findLegacySeedMovieIds(db) {
  const candidates = await db('movies')
    .whereIn(['id', 'slug'], LEGACY_SEED_MOVIES)
    .select('id', 'slug', 'poster_url');
  return candidates.filter(isLegacySeedMovie).map((movie) => movie.id);
}

/**
 * Verifies exact base fixtures from seeds 01..08 are completely present before allowing
 * `ensureBaseFixtures` to skip replaying 01..08 without CORE_SEED_DEMO_PASSWORD.
 * Fails closed before any mutation if any seed (especially 06 showtimes or 07 showtime_seats) is partial.
 */
export async function assertCompleteBaseFixtures(db) {
  const hint = 'Set CORE_SEED_DEMO_PASSWORD or run complete core seeds 01..08 first.';

  // Seed 01 & 03: exact 4 demo users + active HCM-CENTRAL manager/staff cluster assignments
  const expectedUsers = Object.values(DEMO_USERS);
  const userRows = await db('users')
    .whereIn(
      'id',
      expectedUsers.map((u) => u.id),
    )
    .select('id', 'email', 'status');
  const userById = new Map(userRows.map((u) => [u.id, u]));
  for (const expected of expectedUsers) {
    const actual = userById.get(expected.id);
    assert(
      actual && actual.email === expected.email && actual.status === 'ACTIVE',
      `Missing or invalid base demo user ${expected.email} (seed 01/03). ${hint}`,
    );
  }
  const assignments = await db('user_cluster_assignments')
    .whereIn('user_id', [DEMO_USERS.manager.id, DEMO_USERS.staff.id])
    .where({ cluster_id: CLUSTER_IDS.HCM_CENTRAL, active: true })
    .select('user_id', 'assignment_role');
  for (const [role, userId] of [
    ['manager', DEMO_USERS.manager.id],
    ['staff', DEMO_USERS.staff.id],
  ]) {
    assert(
      assignments.some((a) => a.user_id === userId && a.assignment_role === role),
      `Missing active ${role} cluster assignment on HCM-CENTRAL (seed 03). ${hint}`,
    );
  }

  // Seed 02: exact clusters, cinemas, 3 legacy rooms, and 9 physical seats
  const clusterRows = await db('cinema_clusters')
    .whereIn('id', [CLUSTER_IDS.HCM_CENTRAL, CLUSTER_IDS.HN_CENTRAL])
    .select('id');
  assert.equal(clusterRows.length, 2, `Missing base cinema clusters (seed 02). ${hint}`);
  const cinemaRows = await db('cinemas')
    .whereIn('id', [CINEMA_IDS.NGUYEN_TRAI, CINEMA_IDS.HOAN_KIEM])
    .select('id');
  assert.equal(cinemaRows.length, 2, `Missing base cinemas (seed 02). ${hint}`);
  const roomRows = await db('rooms').whereIn('id', legacyRooms).select('id');
  assert.equal(roomRows.length, legacyRooms.length, `Missing base rooms (seed 02). ${hint}`);
  const seatRows = await db('seats')
    .whereIn(
      'id',
      BASE_SEATS.map((s) => s.id),
    )
    .select('id', 'room_id', 'status');
  const seatById = new Map(seatRows.map((s) => [s.id, s]));
  for (const expectedSeat of BASE_SEATS) {
    const actual = seatById.get(expectedSeat.id);
    assert(
      actual && actual.room_id === expectedSeat.room_id,
      `Missing base physical seat ${expectedSeat.id} (seed 02). ${hint}`,
    );
  }

  // Seed 04: active open-ended pricing rules and active combos
  const expectedRuleIds = BASE_PRICING_RULES.filter(
    (r) => r.status === 'ACTIVE' && r.valid_to === null,
  ).map((r) => r.id);
  const ruleRows = await db('pricing_rules')
    .whereIn('id', expectedRuleIds)
    .where({ status: 'ACTIVE' })
    .select('id');
  assert.equal(
    ruleRows.length,
    expectedRuleIds.length,
    `Missing active base pricing rules (seed 04). ${hint}`,
  );
  const expectedComboIds = BASE_COMBOS.filter((c) => c.status === 'ACTIVE').map((c) => c.id);
  const comboRows = await db('combos')
    .whereIn('id', expectedComboIds)
    .where({ status: 'ACTIVE' })
    .select('id');
  assert.equal(
    comboRows.length,
    expectedComboIds.length,
    `Missing active base combos (seed 04). ${hint}`,
  );

  // Seed 05: exact 8 base genres + all 12 legacy seed movies
  const genreRows = await db('genres').whereIn('id', BASE_GENRE_IDS).select('id');
  assert.equal(genreRows.length, BASE_GENRE_IDS.length, `Missing base genres (seed 05). ${hint}`);
  const legacyMovieIds = await findLegacySeedMovieIds(db);
  assert.equal(
    legacyMovieIds.length,
    LEGACY_SEED_MOVIES.length,
    `Incomplete base legacy movies from seed 05 (found ${legacyMovieIds.length}/${LEGACY_SEED_MOVIES.length}). ${hint}`,
  );

  // Seed 06: exact 8 showtimes with matching movie/cinema/room/format/start_at
  const baseShowtimeRows = await db('showtimes')
    .whereIn(
      'id',
      BASE_SHOWTIMES.map((s) => s.id),
    )
    .select('id', 'movie_id', 'cinema_id', 'room_id', 'format', 'start_at', 'status');
  const showtimeById = new Map(baseShowtimeRows.map((s) => [s.id, s]));
  for (const expected of BASE_SHOWTIMES) {
    const actual = showtimeById.get(expected.id);
    assert(
      actual &&
        actual.movie_id === expected.movie_id &&
        actual.cinema_id === expected.cinema_id &&
        actual.room_id === expected.room_id &&
        actual.format === expected.format &&
        new Date(actual.start_at).getTime() === Date.parse(expected.start_at),
      `Missing or mismatched base showtime ${expected.id} (seed 06). ${hint}`,
    );
  }

  // Seed 07: exact 21 showtime_seats snapshots for all 6 on_sale showtimes from seed 06
  const expectedSeed07Seats = buildShowtimeSeatSeedRows(ON_SALE_DEMO_SHOWTIMES, BASE_SEATS);
  const seed07SeatRows = await db('showtime_seats')
    .whereIn('showtime_id', ON_SALE_DEMO_SHOWTIME_IDS)
    .select('showtime_id', 'seat_id');
  const seed07PairSet = new Set(seed07SeatRows.map((r) => `${r.showtime_id}:${r.seat_id}`));
  for (const expected of expectedSeed07Seats) {
    assert(
      seed07PairSet.has(`${expected.showtime_id}:${expected.seat_id}`),
      `Missing showtime_seats snapshot ${expected.showtime_id}:${expected.seat_id} (seed 07). ${hint}`,
    );
  }

  // Seed 08: exact 40 UI demo catalogue movies + 22 showtimes + their seat snapshots
  const uiMovieRows = await db('movies').whereIn('id', UI_DEMO_MOVIE_IDS).select('id');
  assert.equal(
    uiMovieRows.length,
    UI_DEMO_MOVIE_IDS.length,
    `Missing UI demo catalogue movies (seed 08: found ${uiMovieRows.length}/${UI_DEMO_MOVIE_IDS.length}). ${hint}`,
  );
  const uiShowtimeIds = UI_DEMO_SHOWTIME_FIXTURES.map((s) => s.id);
  const uiShowtimeRows = await db('showtimes')
    .whereIn('id', uiShowtimeIds)
    .select('id', 'movie_id', 'room_id', 'status');
  const uiShowtimeById = new Map(uiShowtimeRows.map((s) => [s.id, s]));
  for (const expected of UI_DEMO_SHOWTIME_FIXTURES) {
    const actual = uiShowtimeById.get(expected.id);
    assert(
      actual && actual.movie_id === expected.movie_id && actual.room_id === expected.room_id,
      `Missing or mismatched UI demo showtime ${expected.id} (seed 08). ${hint}`,
    );
  }
  const uiOnSaleShowtimes = uiShowtimeRows.filter((s) => s.status === 'on_sale');
  if (uiOnSaleShowtimes.length > 0) {
    const expectedUiSeats = buildShowtimeSeatSeedRows(uiOnSaleShowtimes, BASE_SEATS);
    const uiSeatRows = await db('showtime_seats')
      .whereIn(
        'showtime_id',
        uiOnSaleShowtimes.map((s) => s.id),
      )
      .select('showtime_id', 'seat_id');
    const uiPairSet = new Set(uiSeatRows.map((r) => `${r.showtime_id}:${r.seat_id}`));
    for (const expected of expectedUiSeats) {
      assert(
        uiPairSet.has(`${expected.showtime_id}:${expected.seat_id}`),
        `Missing UI demo showtime_seats snapshot ${expected.showtime_id}:${expected.seat_id} (seed 08). ${hint}`,
      );
    }
  }
}

/**
 * Post-seed invariant check confirming all 8 original showtime IDs from seed 06 remain intact,
 * were remapped to valid non-legacy movies with consistent durations/buffers, and retain seat snapshots.
 */
export async function verifyRetainedLegacyShowtimes(db) {
  const rows = await db('showtimes as s')
    .join('movies as m', 'm.id', 's.movie_id')
    .whereIn(
      's.id',
      BASE_SHOWTIMES.map((s) => s.id),
    )
    .select(
      's.id',
      's.movie_id',
      's.cinema_id',
      's.room_id',
      's.format',
      's.start_at',
      's.end_at',
      's.occupied_until_at',
      's.status',
      'm.slug',
      'm.duration_minutes',
      'm.poster_url',
    );
  assert.equal(
    rows.length,
    BASE_SHOWTIMES.length,
    `Expected all ${BASE_SHOWTIMES.length} original seed-06 showtime IDs to be retained, found ${rows.length}`,
  );
  const byId = new Map(rows.map((row) => [row.id, row]));
  for (const fixture of BASE_SHOWTIMES) {
    const actual = byId.get(fixture.id);
    assert(actual, `Missing retained seed-06 showtime ${fixture.id}`);
    assert.equal(actual.cinema_id, fixture.cinema_id, `Cinema changed for ${fixture.id}`);
    assert.equal(actual.room_id, fixture.room_id, `Room changed for ${fixture.id}`);
    assert.equal(actual.format, fixture.format, `Format changed for ${fixture.id}`);
    const expectedStartMs = Date.parse(fixture.start_at);
    assert.equal(
      new Date(actual.start_at).getTime(),
      expectedStartMs,
      `start_at changed for ${fixture.id}`,
    );
    assert.equal(
      LEGACY_MOVIE_ID_SET.has(actual.movie_id),
      false,
      `Showtime ${fixture.id} still references legacy movie ${actual.movie_id}`,
    );
    assert(
      typeof actual.poster_url === 'string' &&
        actual.poster_url.length > 0 &&
        !actual.poster_url.includes('example.com') &&
        !isLegacySeedPosterUrl(actual.poster_url, actual.slug),
      `Showtime ${fixture.id} points to invalid/legacy poster ${actual.poster_url}`,
    );
    const expectedEndMs = expectedStartMs + actual.duration_minutes * 60_000;
    assert.equal(
      new Date(actual.end_at).getTime(),
      expectedEndMs,
      `end_at mismatch after remap for ${fixture.id}`,
    );
    assert.equal(
      new Date(actual.occupied_until_at).getTime(),
      expectedEndMs + 15 * 60_000,
      `occupied_until_at mismatch after remap for ${fixture.id}`,
    );
  }

  const onSaleSeatCounts = await db('showtime_seats')
    .whereIn('showtime_id', ON_SALE_DEMO_SHOWTIME_IDS)
    .select('showtime_id');
  const countByShowtime = new Map();
  for (const row of onSaleSeatCounts) {
    countByShowtime.set(row.showtime_id, (countByShowtime.get(row.showtime_id) ?? 0) + 1);
  }
  for (const id of ON_SALE_DEMO_SHOWTIME_IDS) {
    assert(
      (countByShowtime.get(id) ?? 0) > 0,
      `Retained on_sale seed-06 showtime ${id} has no showtime_seats snapshot`,
    );
  }
}

// Widths divisible by four keep the central aisle between pairs.
export function layout(roomId) {
  const [width, height] = [
    [16, 10],
    [12, 8],
    [12, 9],
  ][legacyRooms.indexOf(roomId)] ?? [8, 7];
  const seats = [];
  for (let y = 0; y < height; y++) {
    const row_label = String.fromCharCode(65 + y);
    let pair = null;
    for (let x = 0; x < width; x++) {
      const couple = y === height - 1;
      if (couple && x % 2 === 0) pair = randomUUID();
      // Retain the existing B01 VIP ticket and its adjacent companion.
      const vip = y >= 3 || (width > 8 && y === 1 && x < 2);
      seats.push({
        room_id: roomId,
        row_label,
        seat_number: x + 1,
        seat_code: row_label + String(x + 1).padStart(2, '0'),
        display_order: seats.length + 1,
        position_x: x,
        position_y: y,
        seat_group_id: pair,
        type: couple ? 'COUPLE' : vip ? 'VIP' : 'NORMAL',
      });
    }
  }
  return { width, height, seats };
}

export async function expandRooms(db, ids, types) {
  await db.raw('lock table rooms, seats, showtimes, showtime_seats in share row exclusive mode');
  for (const id of ids) {
    const room = await db('rooms').where({ id }).first();
    assert(room, 'Run the core demo seeds first');
    const { width, height, seats } = layout(id);
    const old = await db('seats').where({ room_id: id });
    if (old.length === seats.length && room.total_cols === width && room.total_rows === height)
      continue;
    assert([2, 5, 48].includes(old.length), 'Unexpected custom layout');
    const shows = db('showtimes').where({ room_id: id }).whereNot('status', 'draft').select('id');
    assert(
      !(await db('showtime_seats').whereIn('showtime_id', shows).where({ status: 'HELD' }).first()),
      'Active holds in room',
    );
    const add = [];
    for (const { type, ...seat } of seats) {
      const existing = old.find((x) => x.seat_code === seat.seat_code);
      const seat_type_id = types.find((t) => t.code === type).id;
      if (!existing) {
        add.push({ ...seat, id: randomUUID(), seat_type_id });
        continue;
      }
      if (existing.seat_type_id !== seat_type_id) {
        assert(
          existing.seat_group_id &&
            !(await db('booking_seats').where({ seat_id: existing.id }).first()),
          'Cannot reclassify a sold seat',
        );
      }
      if (existing.display_order !== seat.display_order || existing.seat_type_id !== seat_type_id)
        await db('seats').where({ id: existing.id }).update({
          display_order: seat.display_order,
          seat_type_id,
          seat_group_id: seat.seat_group_id,
        });
    }
    assert.equal(add.length + old.length, seats.length);
    await db('seats').insert(add);
    await db('rooms')
      .where({ id })
      .update({ total_rows: height, total_cols: width, layout_version: room.layout_version + 1 });
    // Materialize availability for missing positions; existing tickets stay linked.
    await db.raw(
      `insert into showtime_seats(showtime_id,seat_id,status)
    select s.id,p.id,(case when p.status='ACTIVE' then 'AVAILABLE' else 'BLOCKED' end)::showtime_seat_status from showtimes s join seats p on p.room_id=s.room_id
    where s.room_id=? and s.status<>'draft' and not exists(select 1 from showtime_seats a where a.showtime_id=s.id and a.seat_id=p.id)`,
      [id],
    );
    await db('showtimes')
      .where({ room_id: id })
      .whereNot('status', 'draft')
      .update({
        sellable_seat_count: seats.length - old.filter((x) => x.status !== 'ACTIVE').length,
      });
  }
}

export async function verifyLayouts(db) {
  const invalid = await db.raw(`select s.id from showtimes s join rooms r on r.id=s.room_id
 left join showtime_seats a on a.showtime_id=s.id left join seats p on p.id=a.seat_id
 where s.status<>'draft' group by s.id,r.id having
 count(p.id)<>r.total_cols*r.total_rows or bool_or(p.room_id<>r.id)
 or not s.format=any(r.supported_formats)
 or count(*) filter(where a.status<>'BLOCKED')<>s.sellable_seat_count`);
  assert.equal(invalid.rowCount, 0, 'Invalid showtime inventory');
  const pairs =
    await db.raw(`select seat_group_id from seats p join seat_types t on t.id=p.seat_type_id
 where t.code='COUPLE' group by seat_group_id having seat_group_id is null or count(*)<>2
 or count(distinct room_id)<>1 or count(distinct row_label)<>1 or max(seat_number)-min(seat_number)<>1`);
  assert.equal(pairs.rowCount, 0, 'Invalid pair');
  const sold = await db.raw(`select b.booking_id from booking_seats b join seats s on s.id=b.seat_id
 join pricing_rules p on p.id=b.pricing_rule_id where s.seat_group_id is not null
 group by b.booking_id,s.seat_group_id having count(*)<>2 or sum(b.price_vnd)<>max(p.price_vnd)`);
  assert.equal(sold.rowCount, 0, 'Incomplete or incorrectly priced pair');
}
