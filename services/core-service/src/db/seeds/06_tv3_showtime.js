import { demoSeedPassword, DEMO_USERS } from '../fixtures/auth-demo.js';
import { CINEMA_IDS, ROOM_IDS } from './02_tv2_cinema_room_seat.js';

const BUFFER_MINUTES = 15;
const MINUTE_MS = 60_000;

const movieId = (n) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const showtimeId = (n) => `31000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

export const SHOWTIME_IDS = Object.freeze({
  NT_IMAX_DAY1_EVENING: showtimeId(1),
  NT_IMAX_DAY1_LATE: showtimeId(2),
  NT_2D_DAY1_EVENING: showtimeId(3),
  HK_3D_DAY1_EVENING: showtimeId(4),
  NT_IMAX_DAY2_AFTERNOON: showtimeId(5),
  HK_3D_DAY2_EVENING: showtimeId(6),
  NT_2D_DAY2_DRAFT: showtimeId(7),
  NT_IMAX_PAST_COMPLETED: showtimeId(8),
});

function buildShowtimeRow({
  id,
  movieNumber,
  durationMinutes,
  cinemaId,
  roomId,
  format,
  startIso,
  status,
  sellableSeatCount,
  createdBy,
}) {
  const startMs = Date.parse(startIso);
  const endMs = startMs + durationMinutes * MINUTE_MS;
  const occupiedMs = endMs + BUFFER_MINUTES * MINUTE_MS;

  return {
    id,
    movie_id: movieId(movieNumber),
    cinema_id: cinemaId,
    room_id: roomId,
    format,
    start_at: new Date(startMs).toISOString(),
    end_at: new Date(endMs).toISOString(),
    buffer_minutes: BUFFER_MINUTES,
    occupied_until_at: new Date(occupiedMs).toISOString(),
    sellable_seat_count: status === 'draft' ? null : sellableSeatCount,
    status,
    created_by: createdBy,
  };
}

// Stable demo showtimes across 2 cinemas, 3 rooms, 3 formats (2D/3D/IMAX), and 2 future VN dates,
// plus 1 draft (for manager publish demo) and 1 completed historical showtime (for reports/history).
// Note: TV4 owns `showtime_seats`; this TV3 seed only populates `showtimes` and exports SHOWTIME_IDS.
export const showtimes = [
  buildShowtimeRow({
    id: SHOWTIME_IDS.NT_IMAX_DAY1_EVENING,
    movieNumber: 1,
    durationMinutes: 120,
    cinemaId: CINEMA_IDS.NGUYEN_TRAI,
    roomId: ROOM_IDS.NT_IMAX_01,
    format: 'IMAX',
    startIso: '2027-06-15T19:00:00+07:00',
    status: 'on_sale',
    sellableSeatCount: 4,
    createdBy: DEMO_USERS.manager.id,
  }),
  buildShowtimeRow({
    id: SHOWTIME_IDS.NT_IMAX_DAY1_LATE,
    movieNumber: 5,
    durationMinutes: 118,
    cinemaId: CINEMA_IDS.NGUYEN_TRAI,
    roomId: ROOM_IDS.NT_IMAX_01,
    format: '3D',
    startIso: '2027-06-15T21:30:00+07:00',
    status: 'on_sale',
    sellableSeatCount: 4,
    createdBy: DEMO_USERS.manager.id,
  }),
  buildShowtimeRow({
    id: SHOWTIME_IDS.NT_2D_DAY1_EVENING,
    movieNumber: 2,
    durationMinutes: 99,
    cinemaId: CINEMA_IDS.NGUYEN_TRAI,
    roomId: ROOM_IDS.NT_2D_02,
    format: '2D',
    startIso: '2027-06-15T19:15:00+07:00',
    status: 'on_sale',
    sellableSeatCount: 2,
    createdBy: DEMO_USERS.manager.id,
  }),
  buildShowtimeRow({
    id: SHOWTIME_IDS.HK_3D_DAY1_EVENING,
    movieNumber: 1,
    durationMinutes: 120,
    cinemaId: CINEMA_IDS.HOAN_KIEM,
    roomId: ROOM_IDS.HK_3D_01,
    format: '3D',
    startIso: '2027-06-15T19:30:00+07:00',
    status: 'on_sale',
    sellableSeatCount: 2,
    createdBy: DEMO_USERS.admin.id,
  }),
  buildShowtimeRow({
    id: SHOWTIME_IDS.NT_IMAX_DAY2_AFTERNOON,
    movieNumber: 1,
    durationMinutes: 120,
    cinemaId: CINEMA_IDS.NGUYEN_TRAI,
    roomId: ROOM_IDS.NT_IMAX_01,
    format: 'IMAX',
    startIso: '2027-06-16T14:00:00+07:00',
    status: 'on_sale',
    sellableSeatCount: 4,
    createdBy: DEMO_USERS.manager.id,
  }),
  buildShowtimeRow({
    id: SHOWTIME_IDS.HK_3D_DAY2_EVENING,
    movieNumber: 3,
    durationMinutes: 95,
    cinemaId: CINEMA_IDS.HOAN_KIEM,
    roomId: ROOM_IDS.HK_3D_01,
    format: '2D',
    startIso: '2027-06-16T20:00:00+07:00',
    status: 'on_sale',
    sellableSeatCount: 2,
    createdBy: DEMO_USERS.admin.id,
  }),
  buildShowtimeRow({
    id: SHOWTIME_IDS.NT_2D_DAY2_DRAFT,
    movieNumber: 3,
    durationMinutes: 95,
    cinemaId: CINEMA_IDS.NGUYEN_TRAI,
    roomId: ROOM_IDS.NT_2D_02,
    format: '2D',
    startIso: '2027-06-16T18:00:00+07:00',
    status: 'draft',
    sellableSeatCount: null,
    createdBy: DEMO_USERS.manager.id,
  }),
  buildShowtimeRow({
    id: SHOWTIME_IDS.NT_IMAX_PAST_COMPLETED,
    movieNumber: 1,
    durationMinutes: 120,
    cinemaId: CINEMA_IDS.NGUYEN_TRAI,
    roomId: ROOM_IDS.NT_IMAX_01,
    format: '2D',
    startIso: '2026-12-20T14:00:00+07:00',
    status: 'completed',
    sellableSeatCount: 4,
    createdBy: DEMO_USERS.manager.id,
  }),
];

async function verifyActiveSeatCounts(trx) {
  const roomIds = [...new Set(showtimes.map((row) => row.room_id))];
  const counts = await trx('seats')
    .whereIn('room_id', roomIds)
    .andWhere('status', 'ACTIVE')
    .groupBy('room_id')
    .select('room_id')
    .count('id as active_count');

  const countByRoom = new Map(counts.map((row) => [row.room_id, Number(row.active_count)]));
  for (const row of showtimes) {
    if (row.status === 'draft') continue;
    const expectedActive = countByRoom.get(row.room_id) ?? 0;
    if (row.sellable_seat_count !== expectedActive) {
      throw new Error(
        `TV3 showtime seed sellable_seat_count mismatch for room ${row.room_id}: expected ${expectedActive}, got ${row.sellable_seat_count}`,
      );
    }
  }
}

export async function seed(knex, env = process.env) {
  const password = demoSeedPassword(env);
  if (password === null) return;

  await knex.transaction(async (trx) => {
    await verifyActiveSeatCounts(trx);
    await trx('showtimes').insert(showtimes).onConflict('id').ignore();

    // Ensure no reused fixture UUID silently masks an unrelated showtime row.
    const persisted = await trx('showtimes')
      .whereIn(
        'id',
        showtimes.map((row) => row.id),
      )
      .select('id', 'movie_id', 'cinema_id', 'room_id', 'format', 'start_at');

    const byId = new Map(persisted.map((row) => [row.id, row]));
    for (const fixture of showtimes) {
      const actual = byId.get(fixture.id);
      if (
        !actual ||
        actual.movie_id !== fixture.movie_id ||
        actual.cinema_id !== fixture.cinema_id ||
        actual.room_id !== fixture.room_id ||
        actual.format !== fixture.format ||
        new Date(actual.start_at).getTime() !== Date.parse(fixture.start_at)
      ) {
        throw new Error(`TV3 showtime fixture ID conflict for ${fixture.id}`);
      }
    }
  });
}
