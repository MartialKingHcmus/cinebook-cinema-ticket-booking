import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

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
