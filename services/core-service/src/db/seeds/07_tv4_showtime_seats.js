import { demoSeedPassword } from '../fixtures/auth-demo.js';
import { showtimes } from './06_tv3_showtime.js';

export const ON_SALE_DEMO_SHOWTIMES = Object.freeze(
  showtimes.filter((row) => row.status === 'on_sale'),
);

export const ON_SALE_DEMO_SHOWTIME_IDS = Object.freeze(ON_SALE_DEMO_SHOWTIMES.map((row) => row.id));

export function buildShowtimeSeatSeedRows(targetShowtimes, roomSeats) {
  const seatsByRoom = new Map();
  for (const seat of roomSeats) {
    const existing = seatsByRoom.get(seat.room_id) ?? [];
    existing.push(seat);
    seatsByRoom.set(seat.room_id, existing);
  }

  for (const roomSeatList of seatsByRoom.values()) {
    roomSeatList.sort((a, b) => a.id.localeCompare(b.id));
  }

  const eligibleShowtimes = targetShowtimes.filter(
    (showtime) => showtime.status === undefined || showtime.status === 'on_sale',
  );
  const orderedShowtimes = [...eligibleShowtimes].sort((a, b) => a.id.localeCompare(b.id));
  const rows = [];

  for (const showtime of orderedShowtimes) {
    const seatsForRoom = seatsByRoom.get(showtime.room_id) ?? [];
    if (seatsForRoom.length === 0) {
      throw new Error(
        `TV4 showtime_seats seed found no seats in room ${showtime.room_id} for showtime ${showtime.id}`,
      );
    }

    for (const seat of seatsForRoom) {
      rows.push({
        showtime_id: showtime.id,
        seat_id: seat.id,
        status: seat.status === 'ACTIVE' ? 'AVAILABLE' : 'BLOCKED',
      });
    }
  }

  return rows;
}

// Idempotently initializes `showtime_seats` for demo showtimes from 06_tv3_showtime.js whose
// persisted database status is still `on_sale`. Uses ON CONFLICT (showtime_id, seat_id) DO NOTHING
// so repeated runs never create duplicates, never overwrite HELD, BOOKED, or manually BLOCKED seats,
// and never materialize or backfill seats for draft, started, or completed showtimes.
export async function seed(knex, env = process.env) {
  const password = demoSeedPassword(env);
  if (password === null) return;

  await knex.transaction(async (trx) => {
    const persistedShowtimes = await trx('showtimes')
      .whereIn('id', ON_SALE_DEMO_SHOWTIME_IDS)
      .select('id', 'room_id', 'status', 'sellable_seat_count');

    const persistedById = new Map(persistedShowtimes.map((row) => [row.id, row]));
    for (const fixture of ON_SALE_DEMO_SHOWTIMES) {
      const actual = persistedById.get(fixture.id);
      if (!actual) {
        throw new Error(`TV4 showtime_seats seed missing demo showtime ${fixture.id}`);
      }
      if (actual.room_id !== fixture.room_id) {
        throw new Error(
          `TV4 showtime_seats seed room mismatch for showtime ${fixture.id}: expected ${fixture.room_id}, got ${actual.room_id}`,
        );
      }
    }

    const activeOnSaleShowtimes = persistedShowtimes.filter((row) => row.status === 'on_sale');
    if (activeOnSaleShowtimes.length === 0) {
      return;
    }

    const roomIds = [...new Set(activeOnSaleShowtimes.map((row) => row.room_id))];
    const roomSeats = await trx('seats')
      .whereIn('room_id', roomIds)
      .select('id', 'room_id', 'status')
      .orderBy('id', 'asc');

    const rows = buildShowtimeSeatSeedRows(activeOnSaleShowtimes, roomSeats);
    if (rows.length > 0) {
      await trx('showtime_seats').insert(rows).onConflict(['showtime_id', 'seat_id']).ignore();
    }
  });
}
