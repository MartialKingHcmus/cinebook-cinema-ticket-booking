import { openIsolatedTestDatabase } from './postgres-test-database.js';
import { createHash, randomUUID } from 'node:crypto';

async function seedScreening(db, label, { user, movie, type, price, day, previousDay }) {
  const cluster = randomUUID(),
    cinema = randomUUID(),
    room = randomUUID();
  const show = randomUUID(),
    seat = randomUUID(),
    hold = randomUUID(),
    booking = randomUUID(),
    line = randomUUID();
  const reference = 'CBKTEST' + label;
  const start = day + 'T10:00:00Z',
    end = day + 'T12:00:00Z';
  const created = previousDay + 'T17:00:00Z',
    expires = previousDay + 'T17:07:00Z';
  await db('cinema_clusters').insert({
    id: cluster,
    code: 'CLU' + label,
    name: 'Cluster ' + label,
  });
  await db('cinemas').insert({
    id: cinema,
    cluster_id: cluster,
    name: 'Cinema ' + label,
    address: 'Test',
  });
  await db('rooms').insert({
    id: room,
    cinema_id: cinema,
    name: 'Room',
    screen_type: '2D',
    supported_formats: ['2D'],
    total_rows: 1,
    total_cols: 2,
  });
  await db('seats').insert({
    id: seat,
    room_id: room,
    seat_type_id: type,
    row_label: 'A',
    seat_number: 1,
    seat_code: 'A01',
    display_order: 1,
    position_x: 0,
    position_y: 0,
    status: 'ACTIVE',
  });
  const screening = {
    movie_id: movie,
    cinema_id: cinema,
    room_id: room,
    format: '2D',
    buffer_minutes: 15,
    created_by: user,
  };
  await db('showtimes').insert([
    {
      ...screening,
      id: show,
      start_at: start,
      end_at: end,
      occupied_until_at: day + 'T12:15:00Z',
      sellable_seat_count: 2,
      status: 'on_sale',
    },
    {
      ...screening,
      id: randomUUID(),
      start_at: day + 'T13:00:00Z',
      end_at: day + 'T15:00:00Z',
      occupied_until_at: day + 'T15:15:00Z',
      sellable_seat_count: null,
      status: 'draft',
    },
  ]);
  await db('showtime_seats').insert({ showtime_id: show, seat_id: seat, status: 'AVAILABLE' });
  await db('seat_holds').insert({
    id: hold,
    showtime_id: show,
    actor_type: 'CUSTOMER',
    user_id: user,
    status: 'CONVERTED',
    created_at: created,
    expires_at: expires,
  });
  await db('bookings').insert({
    id: booking,
    booking_code: reference,
    hold_id: hold,
    user_id: user,
    showtime_id: show,
    showtime_start_at: start,
    showtime_end_at: end,
    status: 'CONFIRMED',
    notification_status: 'SENT',
    subtotal_vnd: 95000,
    total_vnd: 95000,
    created_at: created,
    expires_at: expires,
    confirmed_at: created,
  });
  await db('showtime_seats')
    .where({ showtime_id: show, seat_id: seat })
    .update({ status: 'BOOKED', current_booking_id: booking });
  await db('booking_seats').insert({
    id: line,
    booking_id: booking,
    showtime_id: show,
    seat_id: seat,
    seat_code_snapshot: 'A01',
    seat_type_snapshot: 'VIP',
    price_vnd: 95000,
    pricing_rule_id: price,
  });
  await db('tickets').insert({
    id: randomUUID(),
    booking_id: booking,
    booking_seat_id: line,
    showtime_id: show,
    ticket_code: 'TKTEST' + label,
    qr_token_hash: createHash('sha256').update(randomUUID()).digest('hex'),
    qr_key_version: 1,
    status: 'VALID',
  });
  return { cluster, cinema, seat, booking, reference };
}

export async function seedReportBookings(db, day = '2026-12-20') {
  const ids = {
    day,
    previousDay: new Date(Date.parse(day) - 86400000).toISOString().slice(0, 10),
    user: randomUUID(),
    movie: randomUUID(),
    type: randomUUID(),
    price: randomUUID(),
  };
  await db('users').insert({
    id: ids.user,
    email: 'report@example.test',
    password_hash: 'fixture',
    full_name: 'Report Test',
    status: 'ACTIVE',
  });
  await db('movies').insert({
    id: ids.movie,
    title: 'Test',
    slug: 'report-test',
    duration_minutes: 120,
    status: 'now_showing',
  });
  await db('seat_types').insert({ id: ids.type, code: 'VIP', name: 'VIP' });
  await db('pricing_rules').insert({
    id: ids.price,
    name: 'Test',
    scope_type: 'GLOBAL',
    seat_type_id: ids.type,
    price_vnd: 95000,
    status: 'ACTIVE',
  });
  const a = await seedScreening(db, 'A', ids);
  const b = await seedScreening(db, 'B', ids);
  return { ids, a, b };
}

export async function withIsolatedDatabase(service, migrations, run) {
  if (!Object.keys(migrations).length) throw new Error('Missing migrations for ' + service);
  const context = await openIsolatedTestDatabase({
    envName: service.toUpperCase() + '_TEST_DATABASE_URL',
    expectedDatabase: 'cinebook_' + service + '_test',
    schemaPrefix: 'tv5_reports_http_',
    requiredExtension: service === 'core' ? 'btree_gist' : undefined,
  });
  try {
    const { db, name } = await context.createSchema();
    await db.migrate.latest({
      schemaName: name,
      migrationSource: {
        getMigrations: () => Object.keys(migrations).sort(),
        getMigrationName: (path) => path.split('/').at(-1),
        getMigration: (path) => migrations[path],
      },
    });
    await run(db);
  } finally {
    await context.close();
  }
}

export function withReportsDatabase(run) {
  const migrations = import.meta.glob('../../src/db/migrations/2026121400[0-9][0-9]_*.js', {
    eager: true,
  });
  return withIsolatedDatabase('core', migrations, run);
}
