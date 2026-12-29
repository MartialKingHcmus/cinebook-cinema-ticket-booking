import {
  expandRooms,
  findLegacySeedMovieIds,
  legacyRooms,
  verifyLayouts,
} from './manager-demo-layout.mjs';
// Local Compose only. Run from the repository root with npm run seed:run.
import knex from 'knex';
import assert from 'node:assert/strict';
import { randomUUID as uuid, createHash } from 'node:crypto';
import {
  deriveQrToken,
  hashQrToken,
  generateBookingCode,
  generateTicketCode,
} from '../services/core-service/src/modules/bookings/crypto.js';
import { buildReport } from '../services/core-service/src/modules/reports/reports.service.js';
import { reportRepository } from '../services/core-service/src/modules/reports/reports.repository.js';
import { paymentFacts } from '../services/payment-service/src/modules/payments/ledger.service.js';
assert.equal(process.env.NODE_ENV, 'development');
assert(
  process.argv.length <= 3 && [undefined, '--dry-run', '--check'].includes(process.argv[2]),
  'Expected --dry-run, --check or no flag',
);
function database(user, port) {
  return knex({
    client: 'pg',
    connection: {
      host: '127.0.0.1',
      port: Number(process.env['DEMO_' + user.toUpperCase() + '_PORT'] ?? port),
      user,
      database: user + '_db',
      password: process.env[user.toUpperCase() + '_DB_PASSWORD'],
    },
  });
}
const core = database('core', 5433),
  payment = database('payment', 5434);
const hash = (x) => createHash('sha256').update(x).digest('hex');
const now = Date.now(),
  minute = 60000,
  day = 1440 * minute;
const date = (t) => new Date(+t + 7 * 3600000).toISOString().slice(0, 10);
const start = Date.parse(date(now) + 'T00:00:00+07:00');
const offset = (i) => date(start + i * day);
const manager = async (db) =>
  db('users as u')
    .join('user_cluster_assignments as a', 'a.user_id', 'u.id')
    .where({ email: 'manager@example.test', assignment_role: 'manager', active: true })
    .select('u.id', 'cluster_id');
// Repertory screenings before the oldest public release. Metadata and posters: Moveek.
async function replaceLegacyMovies(db) {
  const archival = [
    [
      'inside-out-2',
      'Những Mảnh Ghép Cảm Xúc 2',
      '2024-06-14',
      96,
      '66387f7854ea1842366306',
      'Hoạt hình',
    ],
    ['nha-ba-nu', 'Nhà Bà Nữ', '2023-01-22', 102, '63aa718eadfa6039861478', 'Gia đình'],
    [
      'lat-mat-7-mot-dieu-uoc',
      'Lật Mặt 7: Một Điều Ước',
      '2024-04-26',
      138,
      '660b774560316468299715',
      'Gia đình',
    ],
    ['mai', 'Mai', '2024-02-10', 131, '659e1b1f0d464380184708', 'Tình cảm'],
    [
      'dao-pho-va-piano',
      'Đào, Phở Và Piano',
      '2024-02-10',
      100,
      '65d414474b3ff830746086',
      'Chính kịch',
    ],
    ['bo-gia', 'Bố Già', '2021-03-12', 128, '60364c9c69424282826538', 'Hài'],
  ];
  for (const [slug, title, release_date, duration_minutes, poster, genre] of archival) {
    if (await db('movies').where({ slug }).first()) continue;
    const id = uuid();
    await db('movies').insert({
      id,
      slug,
      title,
      release_date,
      duration_minutes,
      status: 'hidden',
      poster_url: 'https://cdn.moveek.com/storage/media/cache/hero_poster/' + poster + '.webp',
    });
    await db('movie_genres').insert({
      movie_id: id,
      genre_id: (await db('genres').where({ name: genre }).first()).id,
    });
  }
  const legacy = await findLegacySeedMovieIds(db);
  if (!legacy.length) return;
  const available = await db('movies')
    .whereNotIn('id', legacy)
    .whereIn('status', ['hidden', 'now_showing'])
    .whereLike('poster_url', 'https://cdn.moveek.com/%')
    .select('*', db.raw('release_date::text as released'))
    .orderBy('slug');
  const shows = await db('showtimes').whereIn('movie_id', legacy);
  const ids = shows.map((x) => x.id);
  const foreign = await db('bookings as b')
    .whereIn('showtime_id', ids)
    .whereNotExists(
      db('booking_events as e')
        .whereRaw('e.booking_id=b.id')
        .whereRaw("e.payload->>'source'='manager-demo'"),
    )
    .first();
  assert(!foreign, 'Cannot change a non-demo booking');
  for (const show of shows) {
    const choices = available.filter(
      (m) =>
        m.released <= date(show.start_at) &&
        (m.status === 'now_showing' || +show.start_at < now) &&
        m.duration_minutes <= 135,
    );
    assert(choices.length > 0, `No replacement movie available for legacy showtime ${show.id}`);
    const movie = choices[parseInt(hash(show.id).slice(0, 6), 16) % choices.length];
    const end_at = new Date(+show.start_at + movie.duration_minutes * minute);
    await db('showtimes')
      .where({ id: show.id })
      .update({ movie_id: movie.id, end_at, occupied_until_at: new Date(+end_at + 15 * minute) });
    await db('bookings').where({ showtime_id: show.id }).update({ showtime_end_at: end_at });
  }
  await db('movie_genres').whereIn('movie_id', legacy).del();
  await db('movies').whereIn('id', legacy).del();
  console.log('Legacy movies replaced, shows retained', legacy.length, shows.length);
}
// Run the existing fixtures in dependency order, inside the outer dry-run transaction.
// The original showtime seeds expect the tiny initial rooms, so never replay them on
// an expanded database. Keeping this entry point separate also preserves Core-only tests.
async function ensureBaseFixtures(db) {
  if (await db('rooms').where({ id: '46000000-0000-4000-8000-000000000001' }).first()) return;
  if (!process.env.CORE_SEED_DEMO_PASSWORD) {
    const demoUsers = await db('users')
      .whereIn('email', [
        'admin@example.test',
        'manager@example.test',
        'staff@example.test',
        'demo@example.test',
      ])
      .count('* as n')
      .first();
    const demoManager = await manager(db);
    const baseRooms = await db('rooms').whereIn('id', legacyRooms).count('* as n').first();
    const activeRules = await db('pricing_rules').where({ status: 'ACTIVE' }).first('id');
    const activeCombos = await db('combos').where({ status: 'ACTIVE' }).first('id');
    const uiMovies = await db('movies')
      .where({ status: 'now_showing' })
      .whereLike('poster_url', 'https://cdn.moveek.com/%')
      .first('id');
    if (
      Number(demoUsers?.n) === 4 &&
      demoManager.length > 0 &&
      Number(baseRooms?.n) === legacyRooms.length &&
      activeRules &&
      activeCombos &&
      uiMovies
    ) {
      return;
    }
    throw Error('Set CORE_SEED_DEMO_PASSWORD for the initial demo accounts (12+ characters).');
  }
  const fixtures = [
    () => import('../services/core-service/src/db/seeds/01_tv1_roles_and_demo_users.js'),
    () => import('../services/core-service/src/db/seeds/02_tv2_cinema_room_seat.js'),
    () => import('../services/core-service/src/db/seeds/03_tv1_demo_cluster_assignments.js'),
    () => import('../services/core-service/src/db/seeds/04_tv2_pricing_combo.js'),
    () => import('../services/core-service/src/db/seeds/05_tv3_movie_genre.js'),
    () => import('../services/core-service/src/db/seeds/06_tv3_showtime.js'),
    () => import('../services/core-service/src/db/seeds/07_tv4_showtime_seats.js'),
    () => import('../services/core-service/src/db/seeds/08_tv3_ui_demo_catalogue.js'),
  ];
  for (const load of fixtures) await (await load()).seed(db);
}
async function seed(db, pay) {
  await db.raw("select pg_advisory_xact_lock(hashtext('manager-demo'))");
  assert(
    process.env.TICKET_QR_SECRET_V1?.length >= 16,
    'Set TICKET_QR_SECRET_V1 before starting Compose; see README.',
  );
  await ensureBaseFixtures(db);
  const [mgr] = await manager(db);
  const staff = await db('users').where({ email: 'staff@example.test' }).first();
  const customer = await db('users').where({ email: 'demo@example.test' }).first();
  const admin = await db('users').where({ email: 'admin@example.test' }).first();
  // Venue references: vincom.com.vn/vincom-center-{landmark-81,ba-trieu}/gioi-thieu.
  // Fictional rooms, seating, prices, customers and sales for local demonstration.
  await replaceLegacyMovies(db);
  const venues = [
    [
      'Cinebook Nguyễn Trãi',
      'CGV Vincom Landmark 81',
      '772 Điện Biên Phủ, Vinhomes Central Park, TP.HCM',
    ],
    ['Cinebook Hoàn Kiếm', 'CGV Vincom Bà Triệu', '191 Bà Triệu, phường Hai Bà Trưng, Hà Nội'],
    [null, 'Galaxy Nguyễn Du', '116 Nguyễn Du, phường Bến Thành, TP.HCM'],
    [null, 'Galaxy Tân Bình', '246 Nguyễn Hồng Đào, phường Tân Bình, TP.HCM'],
    [null, 'BHD Star 3.2', 'Lầu 5, Vincom 3/2, 3C Đường 3/2, TP.HCM'],
    [null, 'Cinestar Quốc Thanh', '271 Nguyễn Trãi, phường Cầu Ông Lãnh, TP.HCM'],
  ];
  const types = await db('seat_types');
  const demoRooms = [];
  for (const [i, [old, name, address]] of venues.entries()) {
    const cinema_id = '30000000-0000-4000-8000-00000000000' + (i + 1);

    const venue = await db('cinemas').where({ id: cinema_id }).first();
    if (!venue && !old)
      await db('cinemas').insert({ id: cinema_id, name, address, cluster_id: mgr.cluster_id });
    else assert([old, name].includes(venue.name));
    if (old && venue.name === old)
      await db('cinemas').where({ id: cinema_id }).update({ name, address, phone: null });
    for (const slot of [0, 1]) {
      const id = (slot ? '47000000' : '46000000') + '-0000-4000-8000-00000000000' + (i + 1);
      demoRooms.push(id);
      if (await db('rooms').where({ id }).first()) continue;
      await db('rooms').insert({
        id,
        cinema_id,
        name: 'Phòng 0' + ((old ? 3 : 1) + slot) + ' - 2D',
        screen_type: '2D',
        supported_formats: ['2D'],
        total_rows: 6,
        total_cols: 8,
      });
      await db('seats').insert(
        Array.from({ length: 48 }, (_, j) => {
          const y = Math.floor(j / 8),
            x = j % 8,
            row_label = 'ABCDEF'[y];
          return {
            id: uuid(),
            room_id: id,
            seat_type_id: types.find((t) => t.code === (y >= 3 ? 'VIP' : 'NORMAL')).id,
            row_label,
            seat_number: x + 1,
            seat_code: row_label + '0' + (x + 1),
            display_order: j + 1,
            position_x: x,
            position_y: y,
          };
        }),
      );
    }
  }
  demoRooms.push(...legacyRooms);
  await expandRooms(db, demoRooms, types);
  const rooms = await db('rooms as r')
    .join('cinemas as c', 'c.id', 'r.cinema_id')
    .where({ 'r.status': 'ACTIVE', 'c.status': 'ACTIVE' })
    .whereIn('r.id', demoRooms)
    .select('r.*', 'c.cluster_id')
    .orderBy('r.id');
  const movies = await db('movies')
    .whereIn('status', ['now_showing', 'hidden'])
    .select('*', db.raw('release_date::text as released'))
    .orderBy('id');
  const rules = await db('pricing_rules')
    .where({ status: 'ACTIVE' })
    .orderByRaw("case when scope_type='CINEMA' then 0 else 1 end, priority desc");
  const combos = await db('combos').where({ status: 'ACTIVE' }).orderBy('id');
  const existing = await db('showtimes');
  const rows = {
    showtimes: [],
    seat_holds: [],
    bookings: [],
    showtime_seats: [],
    booking_seats: [],
    booking_combos: [],
    tickets: [],
    seat_hold_items: [],
    booking_events: [],
  };
  const payments = [],
    refunds = [];
  for (const r of rooms) {
    const legacy = legacyRooms.includes(r.id);
    const screen = r.screen_type;
    const local = r.cluster_id === mgr.cluster_id;
    const seats = await db('seats as s')
      .join('seat_types as t', 't.id', 's.seat_type_id')
      .where({ room_id: r.id })
      .select('s.*', 't.code')
      .orderBy('seat_code');
    const active = seats.filter((s) => s.status === 'ACTIVE');
    const singles = active.filter((s) => !s.seat_group_id);
    assert(singles.length >= 2 && r.supported_formats.includes('2D'));
    const original = r.id.startsWith('4600') && ['1', '2'].includes(r.id.slice(-1));
    const position = rooms
      .filter((room) => !legacyRooms.includes(room.id))
      .findIndex((room) => room.id === r.id);
    const couples = active.filter((s) => s.seat_group_id);
    const width = r.total_cols;
    // One evening feature shared across brands, with staggered starting times.
    for (let i = legacy ? 0 : original ? -90 : -4; i <= 14; i++)
      for (const hour of legacy ? [10, 14, 18] : original ? [11, 19] : [10, 14, 18]) {
        const time = start + i * day + (hour * 60 + (legacy ? 0 : position % 6) * 15) * minute;
        const lottery = parseInt(hash(r.id + date(time) + hour).slice(0, 7), 16);
        const format = screen === 'IMAX' && hour === 14 ? '3D' : screen;
        const eligible = movies.filter(
          (m) => m.released <= date(time) && (m.status === 'now_showing' || i < 0),
        );
        const premium = eligible.filter((m) =>
          format === 'IMAX'
            ? /Dune|Avengers|Godzilla/.test(m.title)
            : /Pororo|Hexed|Wildwood|Ma Mút/.test(m.title),
        );
        const shared = hour === 18 && position < 8;
        const pick = shared ? Math.floor(time / day) : lottery;
        const movie =
          format === '2D' ? eligible[pick % eligible.length] : premium[pick % premium.length];
        assert(movie, 'Missing premium movie fixture');
        const end = time + movie.duration_minutes * minute;
        if (
          existing.some(
            (x) =>
              x.room_id === r.id && +x.start_at < end + 15 * minute && +x.occupied_until_at > time,
          )
        )
          continue;
        const showtime_id = uuid(),
          created = new Date(Math.min(now - 2 * day, time - 18 * day));
        rows.showtimes.push({
          id: showtime_id,
          movie_id: movie.id,
          cinema_id: r.cinema_id,
          room_id: r.id,
          format,
          start_at: new Date(time),
          end_at: new Date(end),
          buffer_minutes: 15,
          occupied_until_at: new Date(end + 15 * minute),
          sellable_seat_count: active.length,
          status: end <= now ? 'completed' : time <= now ? 'started' : 'on_sale',
          created_by: local ? mgr.id : admin.id,
          created_at: created,
          updated_at: created,
        });
        const slots = new Map(
          seats.map((seat) => [
            seat.id,
            {
              seat_id: seat.id,
              showtime_id,
              status: seat.status === 'ACTIVE' ? 'AVAILABLE' : 'BLOCKED',
              current_booking_id: null,
            },
          ]),
        );
        rows.showtime_seats.push(...slots.values());
        const weekend = [0, 6].includes(new Date(time).getUTCDay());
        const groups = legacy
          ? Math.max(1, 5 + (lottery % 4) - Math.floor(i / 2))
          : !original
            ? i > 0
              ? Math.max(0, (lottery % 5) - Math.floor(i / 4))
              : 2 + (lottery % 5) + (hour === 18 ? 2 : 0)
            : i > 0
              ? Math.max(0, (lottery % 7) - Math.floor(i / 3))
              : 2 + (lottery % 5) + (hour === 19 ? 3 : 0) + (weekend ? 3 : 0);
        // Each group gets contiguous seats. Rotate rows to vary occupancy.
        for (let group = 0; group < groups; group++) {
          const n = parseInt(hash(lottery + ':' + group).slice(0, 7), 16);
          const usePair = legacy && group === 0;
          const count = usePair ? 2 : 1 + (n % 3);
          const pairStart = (lottery % (couples.length / 2)) * 2;
          const first = ((group + lottery) % 6) * width + Math.floor(group / 6) * 3;
          const selected = usePair
            ? couples.slice(pairStart, pairStart + 2)
            : legacy
              ? singles
                  .filter((x) => x.position_y === group - 1 && x.position_x >= 2)
                  .slice(0, count)
              : singles.slice(first, first + Math.min(count, width - (first % width)));
          assert(selected.length && selected.every((x) => x.row_label === selected[0].row_label));
          const cancelled = i < 0 && n % 17 === 0;
          const booking_id = uuid();
          if (!cancelled)
            for (const seat of selected) {
              const slot = slots.get(seat.id);
              assert.equal(slot.status, 'AVAILABLE');
              Object.assign(slot, { status: 'BOOKED', current_booking_id: booking_id });
            }
          const hold_id = uuid(),
            payment_id = uuid(),
            booking_code = generateBookingCode();
          const at = Math.min(now - (20 + (n % 1000)) * minute, time - (240 + (n % 1200)) * minute);
          const created_at = new Date(at),
            expires_at = new Date(at + 7 * minute),
            captured = new Date(at + 2 * minute),
            cancelAt = new Date(at + 20 * minute);
          const user_id = n % 19 === 0 ? customer.id : null;
          rows.seat_holds.push({
            id: hold_id,
            showtime_id,
            actor_type: user_id ? 'CUSTOMER' : 'GUEST',
            user_id,
            client_ip_hash: user_id ? null : hash(hold_id),
            status: 'CONVERTED',
            created_at,
            expires_at,
            updated_at: captured,
          });
          let total = 0;
          for (const s of selected) {
            const rule = rules.find(
              (x) =>
                x.seat_type_id === s.seat_type_id &&
                (x.scope_type === 'GLOBAL' ||
                  (x.scope_type === 'CINEMA' && x.scope_id === r.cinema_id)) &&
                (!x.format || x.format === format) &&
                +x.valid_from <= at &&
                (!x.valid_to || +x.valid_to > at),
            );
            assert(rule);
            const price = usePair
              ? Math.floor(rule.price_vnd / 2) + (s === selected[0] ? rule.price_vnd % 2 : 0)
              : rule.price_vnd;
            total += price;
            const seat_id = s.id,
              booking_seat_id = uuid(),
              id = uuid();
            rows.seat_hold_items.push({ hold_id, showtime_id, seat_id });
            rows.booking_seats.push({
              id: booking_seat_id,
              booking_id,
              showtime_id,
              seat_id,
              seat_code_snapshot: s.seat_code,
              seat_type_snapshot: s.code,
              price_vnd: price,
              pricing_rule_id: rule.id,
            });
            const checked = local && !cancelled && time <= now && n % 8 !== 0;
            rows.tickets.push({
              id,
              booking_id,
              booking_seat_id,
              showtime_id,
              ticket_code: generateTicketCode(),
              qr_token_hash: hashQrToken(deriveQrToken(id, 1, process.env.TICKET_QR_SECRET_V1)),
              status: cancelled ? 'CANCELLED' : checked ? 'CHECKED_IN' : 'VALID',
              checked_in_at: checked ? new Date(time - 10 * minute) : null,
              checked_in_by: checked ? staff.id : null,
              created_at: captured,
            });
          }
          if (n % 3 === 1) {
            const c = combos[n % combos.length];
            total += c.price_vnd;
            rows.booking_combos.push({
              booking_id,
              combo_id: c.id,
              name_snapshot: c.name,
              quantity: 1,
              unit_price_vnd: c.price_vnd,
            });
          }
          const reason = 'CUSTOMER_CANCELLED_BEFORE_CUTOFF',
            refund_id = cancelled ? uuid() : null;
          rows.bookings.push({
            id: booking_id,
            booking_code,
            hold_id,
            user_id,
            guest_name: user_id
              ? null
              : ['Minh Anh', 'Hoang Nam', 'Bao Chau', 'Quoc Huy', 'Thuy Linh'][n % 5],
            guest_email: user_id ? null : 'demo' + (n % 120) + '@example.test',
            guest_phone: user_id ? null : '090' + String(n % 10000000).padStart(7, '0'),
            showtime_id,
            showtime_start_at: new Date(time),
            showtime_end_at: new Date(end),
            status: cancelled ? 'CANCELLED' : 'CONFIRMED',
            payment_id,
            subtotal_vnd: total,
            total_vnd: total,
            created_at,
            expires_at,
            confirmed_at: captured,
            notification_status: 'SENT',
            updated_at: cancelled ? cancelAt : captured,
            ...(cancelled
              ? {
                  refund_id,
                  refund_status: 'SUCCEEDED',
                  refund_reason: reason,
                  refund_attempt: 1,
                  refund_requested_at: new Date(at + 19 * minute),
                  refund_amount_vnd: total,
                  cancelled_at: cancelAt,
                }
              : {}),
          });
          for (const [event_type, stamp] of [
            ['BOOKING_CREATED', created_at],
            ['BOOKING_CONFIRMED', captured],
            ...(cancelled ? [['BOOKING_CANCELLED', cancelAt]] : []),
          ]) {
            rows.booking_events.push({
              booking_id,
              event_type,
              payload: { source: 'manager-demo' },
              created_at: stamp,
            });
          }
          payments.push({
            id: payment_id,
            booking_id,
            booking_reference: booking_code,
            amount_vnd: total,
            currency: 'VND',
            provider: 'MOCK',
            status: cancelled ? 'REFUNDED' : 'SUCCEEDED',
            idempotency_key: 'demo-' + booking_id,
            request_hash: hash(booking_id),
            created_at,
            expires_at,
            captured_at: captured,
            updated_at: cancelled ? cancelAt : captured,
          });
          if (cancelled)
            refunds.push({
              id: refund_id,
              payment_id,
              attempt_no: 1,
              amount_vnd: total,
              reason,
              status: 'REFUNDED',
              idempotency_key: 'demo-' + refund_id,
              request_hash: hash(refund_id),
              created_at: new Date(at + 19 * minute),
              updated_at: cancelAt,
              refunded_at: cancelAt,
            });
        }
      }
  }
  for (const [table, data] of Object.entries(rows))
    if (data.length) await db.batchInsert(table, data, 300);
  if (payments.length) await pay.batchInsert('payment_transactions', payments, 300);
  if (refunds.length) await pay.batchInsert('payment_refunds', refunds, 300);
  console.log(
    'Added',
    Object.fromEntries(Object.entries(rows).map(([k, v]) => [k, v.length])),
    payments.length,
    refunds.length,
  );
}
async function verify(db, pay) {
  await verifyLayouts(db);
  assert(
    !(await db('movies')
      .whereNull('poster_url')
      .orWhereLike('poster_url', '%example.com%')
      .orWhere('poster_url', '')
      .first()),
  );
  assert.equal((await findLegacySeedMovieIds(db)).length, 0, 'Legacy seed movies still present');
  assert(
    !(await db('showtimes as a')
      .join('showtimes as b', 'a.room_id', 'b.room_id')
      .whereRaw('a.id<b.id and a.start_at<b.occupied_until_at and b.start_at<a.occupied_until_at')
      .first()),
  );
  assert(
    (await db('bookings').count('* as n').first()).n <= 5000,
    'Report booking budget exceeded',
  );
  const clusterIds = (await manager(db)).map((x) => x.cluster_id);
  assert(clusterIds.length);
  const shows = await db('showtimes as s')
    .join('cinemas as c', 'c.id', 's.cinema_id')
    .whereIn('c.cluster_id', clusterIds)
    .whereNot('s.status', 'draft')
    .select('s.*');
  const scoped = new Map(shows.map((s) => [s.id, s]));
  const tickets = await db('tickets as t')
    .leftJoin('booking_seats as bs', 'bs.id', 't.booking_seat_id')
    .leftJoin('showtime_seats as ss', function () {
      this.on('ss.showtime_id', 't.showtime_id').andOn('ss.seat_id', 'bs.seat_id');
    })
    .select('t.*', 'ss.current_booking_id', 'ss.status as seat_status', 'bs.seat_code_snapshot');
  for (const t of tickets.filter((x) => x.status !== 'CANCELLED')) {
    assert(t.seat_code_snapshot && t.seat_status === 'BOOKED');
    assert.equal(t.current_booking_id, t.booking_id);
  }
  const orders = await db('bookings as b').select(
    'b.*',
    db.raw(
      '(select sum(price_vnd) from booking_seats where booking_id=b.id)+coalesce((select sum(quantity*unit_price_vnd) from booking_combos where booking_id=b.id),0) as calculated',
    ),
  );
  const byId = new Map(orders.map((o) => [o.id, o]));
  const ledger = await pay('payment_transactions as p')
    .leftJoin('payment_refunds as r', 'r.payment_id', 'p.id')
    .select('p.*', 'r.refunded_at', 'r.amount_vnd as refunded');
  const paid = new Map(ledger.filter((p) => p.captured_at).map((p) => [p.booking_id, p]));
  for (const order of orders.filter(
    (o) => o.status === 'CONFIRMED' || o.refund_status === 'SUCCEEDED',
  )) {
    const txn = paid.get(order.id);
    assert(txn && txn.booking_reference === order.booking_code && txn.id === order.payment_id);
    if (order.refund_status === 'SUCCEEDED') assert.equal(txn.refunded, order.total_vnd);
  }
  const movements = [];
  for (const p of ledger) {
    const o = byId.get(p.booking_id);
    if (!o || !p.captured_at) continue;
    assert.equal(+o.calculated, p.amount_vnd);
    assert.equal(o.total_vnd, p.amount_vnd);
    if (!scoped.has(o.showtime_id)) continue;
    movements.push([date(p.captured_at), p.amount_vnd]);
    if (p.refunded_at) movements.push([date(p.refunded_at), -p.refunded]);
  }
  let total = 0,
    net = 0;
  for (let i = -90; i <= 14; i += 30) {
    const from = offset(i),
      to = offset(Math.min(i + 29, 14));
    const report = await buildReport(
      {
        repository: reportRepository(db),
        readFacts: (x) => paymentFacts(pay, x),
        limits: { maxDays: 31, maxBookings: 5000, maxBatches: 50, timeoutMs: 10000 },
      },
      { authorized: true, isAdmin: false, effectiveRoles: ['manager'], clusterIds },
      { from, to },
    );
    let sold = 0,
      revenue = 0;
    for (let j = i; j <= Math.min(i + 29, 14); j++) {
      const key = offset(j);
      const ids = new Set(shows.filter((s) => date(s.start_at) === key).map((s) => s.id));
      const count = tickets.filter(
        (t) => ids.has(t.showtime_id) && t.status !== 'CANCELLED',
      ).length;
      const cash = movements.filter(([d]) => d === key).reduce((a, x) => a + x[1], 0);
      const row = report.daily.find((x) => x.day === key);
      const capacity = shows
        .filter((x) => ids.has(x.id))
        .reduce((sum, x) => sum + x.sellable_seat_count, 0);
      if (capacity) assert.equal(row.occupancyPercent, (100 * count) / capacity, key);
      assert.equal(row?.sold ?? 0, count, key);
      assert.equal(row?.revenueVnd ?? 0, cash, key);
      sold += count;
      revenue += cash;
    }
    const capacity = shows
      .filter((x) => date(x.start_at) >= from && date(x.start_at) <= to)
      .reduce((sum, x) => sum + x.sellable_seat_count, 0);
    assert.equal(report.totals.occupancyPercent, capacity ? (100 * sold) / capacity : null);
    assert.equal(report.totals.sold, sold);
    assert.equal(report.totals.revenueVnd, revenue);
    console.log(from, to, report.totals);
    total += sold;
    net += revenue;
  }
  console.log('Manager verified', total, net);
}
try {
  if (process.argv.includes('--check')) await verify(core, payment);
  else
    await core.transaction(async (db) =>
      payment.transaction(async (pay) => {
        await seed(db, pay);
        await verify(db, pay);
        if (process.argv.includes('--dry-run')) throw Error('Dry run rollback');
      }),
    );
} catch (e) {
  if (e.message === 'Dry run rollback') console.log(e.message);
  else {
    console.error(
      e.code,
      e.constraint,
      e.message.slice(-250),
      e.stack
        .split('\n')
        .filter((x) => x.includes('seed-manager'))
        .slice(-3),
    );
    process.exitCode = 1;
  }
} finally {
  await core.destroy();
  await payment.destroy();
}
