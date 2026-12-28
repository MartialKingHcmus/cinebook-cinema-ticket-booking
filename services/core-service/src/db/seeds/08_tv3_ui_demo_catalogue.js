import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { demoSeedPassword, DEMO_USERS } from '../fixtures/auth-demo.js';
import { ROOM_IDS } from './02_tv2_cinema_room_seat.js';
import { buildShowtimeSeatSeedRows } from './07_tv4_showtime_seats.js';

// Demo-only additions. Keep the original TV3/TV4 fixture identities and schedules intact.
const catalogue = JSON.parse(
  readFileSync(new URL('../fixtures/ui-demo-catalogue.json', import.meta.url), 'utf8'),
);
const stableId = (key) => {
  const s = createHash('sha256')
    .update(`cinebook-medicine-preview:${key}`)
    .digest('hex')
    .slice(0, 32);
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-4${s.slice(13, 16)}-8${s.slice(17, 20)}-${s.slice(20)}`;
};
const slug = (value) =>
  value
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 100);
const genreKey = (name) => name.trim().toLowerCase();
const ROOM_FORMATS = [
  [ROOM_IDS.NT_IMAX_01, 'IMAX'],
  [ROOM_IDS.NT_2D_02, '2D'],
  [ROOM_IDS.HK_3D_01, '3D'],
];
// Fixed demo window, separate from the legacy June 2027 fixture schedule.
const FIRST_START = Date.parse('2026-12-28T10:00:00+07:00');
const MINUTE = 60_000;

export async function seed(knex, env = process.env) {
  if (demoSeedPassword(env) === null) return;
  await knex.transaction(async (trx) => {
    const names = [
      ...new Set(catalogue.flatMap((movie) => movie.genres.map((genre) => genre.name))),
    ];
    const existingGenres = await trx('genres').select('id', 'name');
    const genreIds = new Map(existingGenres.map((genre) => [genreKey(genre.name), genre.id]));
    const missingGenres = names
      .filter((name) => !genreIds.has(genreKey(name)))
      .map((name) => ({
        id: stableId(`genre:${name}`),
        name,
        slug: `${slug(name)}-${stableId(`genre:${name}`).slice(0, 6)}`,
      }));
    if (missingGenres.length) await trx('genres').insert(missingGenres);
    for (const genre of missingGenres) genreIds.set(genreKey(genre.name), genre.id);

    const movies = catalogue.map((movie) => ({
      id: movie.id,
      title: movie.title,
      slug: `${slug(movie.title)}-${movie.id.slice(0, 6)}`,
      synopsis: movie.synopsis,
      duration_minutes: movie.durationMinutes || 1,
      age_rating: movie.ageRating,
      release_date: movie.releaseDate,
      director: movie.directors.join(', ') || null,
      cast_names: movie.castNames,
      poster_url: movie.posterUrl,
      backdrop_url: movie.backdropUrl ?? null,
      trailer_url: movie.trailerUrl,
      status: movie.status,
    }));
    await trx('movies').insert(movies).onConflict('id').ignore();
    const persisted = await trx('movies')
      .whereIn(
        'id',
        movies.map((movie) => movie.id),
      )
      .select('id', 'slug', 'duration_minutes');
    const movieById = new Map(persisted.map((movie) => [movie.id, movie]));
    for (const movie of movies) {
      if (movieById.get(movie.id)?.slug !== movie.slug)
        throw new Error(`UI demo movie fixture ID conflict: ${movie.id}`);
    }
    // Backfill only missing artwork for the matching demo fixture. Never replace admin edits.
    for (const movie of movies) {
      if (movie.backdrop_url)
        await trx('movies')
          .where({ id: movie.id, slug: movie.slug, title: movie.title })
          .whereNull('backdrop_url')
          .update({ backdrop_url: movie.backdrop_url });
    }
    const links = catalogue.flatMap((movie) =>
      movie.genres.map((genre) => ({
        movie_id: movie.id,
        genre_id: genreIds.get(genreKey(genre.name)),
      })),
    );
    await trx('movie_genres').insert(links).onConflict(['movie_id', 'genre_id']).ignore();

    const rooms = await trx('rooms')
      .whereIn(
        'id',
        ROOM_FORMATS.map(([id]) => id),
      )
      .select('id', 'cinema_id', 'status', 'supported_formats');
    const roomById = new Map(rooms.map((room) => [room.id, room]));
    const roomSeats = await trx('seats')
      .whereIn(
        'room_id',
        ROOM_FORMATS.map(([id]) => id),
      )
      .select('id', 'room_id', 'status');
    const scheduled = catalogue.filter(
      (movie) => movie.status === 'now_showing' && movie.durationMinutes,
    );
    const showtimes = scheduled.map((movie, index) => {
      const [roomId, format] = ROOM_FORMATS[index % ROOM_FORMATS.length];
      const room = roomById.get(roomId);
      if (!room || room.status !== 'ACTIVE' || !room.supported_formats.includes(format))
        throw new Error(`UI demo room fixture conflict: ${roomId}`);
      const duration = movieById.get(movie.id).duration_minutes;
      const slot = Math.floor(index / ROOM_FORMATS.length);
      const start = FIRST_START + (Math.floor(slot / 3) * 24 + (slot % 3) * 4) * 60 * MINUTE;
      const end = start + duration * MINUTE;
      if (duration + 15 > 240) throw new Error(`UI demo movie duration exceeds slot: ${movie.id}`);
      return {
        id: stableId(`showtime:${movie.id}`),
        movie_id: movie.id,
        cinema_id: room.cinema_id,
        room_id: roomId,
        format,
        start_at: new Date(start).toISOString(),
        end_at: new Date(end).toISOString(),
        buffer_minutes: 15,
        occupied_until_at: new Date(end + 15 * MINUTE).toISOString(),
        sellable_seat_count: roomSeats.filter(
          (seat) => seat.room_id === roomId && seat.status === 'ACTIVE',
        ).length,
        status: 'on_sale',
        created_by: DEMO_USERS.admin.id,
      };
    });
    await trx('showtimes').insert(showtimes).onConflict('id').ignore();
    const current = await trx('showtimes')
      .whereIn(
        'id',
        showtimes.map((showtime) => showtime.id),
      )
      .select('id', 'movie_id', 'room_id', 'cinema_id', 'format', 'start_at', 'status');
    const byId = new Map(current.map((showtime) => [showtime.id, showtime]));
    for (const fixture of showtimes) {
      const actual = byId.get(fixture.id);
      if (
        !actual ||
        actual.movie_id !== fixture.movie_id ||
        actual.room_id !== fixture.room_id ||
        actual.cinema_id !== fixture.cinema_id ||
        actual.format !== fixture.format ||
        new Date(actual.start_at).getTime() !== Date.parse(fixture.start_at)
      )
        throw new Error(`UI demo showtime fixture ID conflict: ${fixture.id}`);
    }
    const seatRows = buildShowtimeSeatSeedRows(current, roomSeats);
    if (seatRows.length)
      await trx('showtime_seats').insert(seatRows).onConflict(['showtime_id', 'seat_id']).ignore();
  });
}
