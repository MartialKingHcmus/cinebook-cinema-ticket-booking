import { escapeLikeLiteral } from './catalog-http.js';

const SORT_ORDER_SQL = {
  releaseDate: {
    asc: 'movies.release_date ASC NULLS LAST, movies.id ASC',
    desc: 'movies.release_date DESC NULLS LAST, movies.id DESC',
  },
  title: {
    asc: 'movies.title ASC, movies.id ASC',
    desc: 'movies.title DESC, movies.id DESC',
  },
  createdAt: {
    asc: 'movies.created_at ASC, movies.id ASC',
    desc: 'movies.created_at DESC, movies.id DESC',
  },
  updatedAt: {
    asc: 'movies.updated_at ASC, movies.id ASC',
    desc: 'movies.updated_at DESC, movies.id DESC',
  },
};

function selectMovieColumns(knex) {
  return [
    'movies.id',
    'movies.title',
    'movies.slug',
    'movies.synopsis',
    'movies.duration_minutes',
    'movies.director',
    'movies.cast_names',
    'movies.poster_url',
    'movies.trailer_url',
    'movies.age_rating',
    knex.raw("to_char(movies.release_date, 'YYYY-MM-DD') as release_date"),
    'movies.status',
    'movies.created_at',
    'movies.updated_at',
  ];
}

function applyMovieFilters(queryBuilder, { q, status, statuses, genreId }) {
  if (status) {
    queryBuilder.where('movies.status', status);
  } else if (Array.isArray(statuses) && statuses.length > 0) {
    queryBuilder.whereIn('movies.status', statuses);
  }

  if (q) {
    queryBuilder.whereRaw("movies.title ILIKE ? ESCAPE '\\'", [`%${escapeLikeLiteral(q)}%`]);
  }

  if (genreId) {
    queryBuilder.whereExists(function filterByGenre() {
      this.select(1)
        .from('movie_genres')
        .whereRaw('movie_genres.movie_id = movies.id')
        .andWhere('movie_genres.genre_id', genreId);
    });
  }
}

export async function loadGenresByMovieIds(db, movieIds) {
  const map = new Map();
  if (movieIds.length === 0) return map;

  const rows = await db('movie_genres')
    .join('genres', 'genres.id', 'movie_genres.genre_id')
    .whereIn('movie_genres.movie_id', movieIds)
    .select('movie_genres.movie_id', 'genres.id', 'genres.name', 'genres.slug')
    .orderBy([
      { column: 'genres.name', order: 'asc' },
      { column: 'genres.id', order: 'asc' },
    ]);

  for (const row of rows) {
    const list = map.get(row.movie_id) ?? [];
    list.push({ id: row.id, name: row.name, slug: row.slug });
    map.set(row.movie_id, list);
  }
  return map;
}

export async function listMovies(
  db,
  { q, status, statuses, genreId, page, pageSize, sort, order },
) {
  const direction = order === 'asc' ? 'asc' : 'desc';
  const orderSql = SORT_ORDER_SQL[sort]?.[direction] ?? SORT_ORDER_SQL.updatedAt.desc;
  const offset = (page - 1) * pageSize;

  const countQuery = db('movies');
  applyMovieFilters(countQuery, { q, status, statuses, genreId });
  const [{ count }] = await countQuery.count('* as count');
  const totalItems = Number(count);

  if (totalItems === 0) {
    return { items: [], genresByMovieId: new Map(), totalItems: 0 };
  }

  const listQuery = db('movies').select(selectMovieColumns(db));
  applyMovieFilters(listQuery, { q, status, statuses, genreId });
  const items = await listQuery.orderByRaw(orderSql).limit(pageSize).offset(offset);

  const genresByMovieId = await loadGenresByMovieIds(
    db,
    items.map((row) => row.id),
  );
  return { items, genresByMovieId, totalItems };
}

export async function suggestMovies(db, { q, limit, statuses }) {
  return db('movies')
    .select(['movies.id', 'movies.title', 'movies.slug', 'movies.poster_url'])
    .whereIn('movies.status', statuses)
    .whereRaw("movies.title ILIKE ? ESCAPE '\\'", [`%${escapeLikeLiteral(q)}%`])
    .orderBy([
      { column: 'movies.title', order: 'asc' },
      { column: 'movies.id', order: 'asc' },
    ])
    .limit(limit);
}

export async function findMovieById(db, id, { forUpdate = false } = {}) {
  const query = db('movies').select(selectMovieColumns(db)).where('movies.id', id);
  if (forUpdate) query.forUpdate();
  return query.first();
}

export async function insertMovie(trx, movieRow) {
  const [inserted] = await trx('movies').insert(movieRow).returning('id');
  return findMovieById(trx, inserted.id);
}

export async function updateMovie(trx, id, patch) {
  const updateFields = { updated_at: trx.fn.now() };
  if (patch.title !== undefined) updateFields.title = patch.title;
  if (patch.slug !== undefined) updateFields.slug = patch.slug;
  if (patch.durationMinutes !== undefined) updateFields.duration_minutes = patch.durationMinutes;
  if (patch.status !== undefined) updateFields.status = patch.status;
  if (patch.synopsis !== undefined) updateFields.synopsis = patch.synopsis;
  if (patch.director !== undefined) updateFields.director = patch.director;
  if (patch.castNames !== undefined) updateFields.cast_names = patch.castNames;
  if (patch.posterUrl !== undefined) updateFields.poster_url = patch.posterUrl;
  if (patch.trailerUrl !== undefined) updateFields.trailer_url = patch.trailerUrl;
  if (patch.ageRating !== undefined) updateFields.age_rating = patch.ageRating;
  if (patch.releaseDate !== undefined) updateFields.release_date = patch.releaseDate;

  await trx('movies').where({ id }).update(updateFields);
  return findMovieById(trx, id);
}

export async function replaceMovieGenres(trx, movieId, genreIds) {
  await trx('movie_genres').where({ movie_id: movieId }).del();
  if (genreIds.length > 0) {
    await trx('movie_genres').insert(
      genreIds.map((genreId) => ({ movie_id: movieId, genre_id: genreId })),
    );
  }
}

export async function hasMovieGenres(trx, movieId) {
  const row = await trx('movie_genres').select('genre_id').where({ movie_id: movieId }).first();
  return Boolean(row);
}

async function hasShowtimesTable(trx) {
  const { rows } = await trx.raw("SELECT to_regclass('public.showtimes') AS reg");
  return Boolean(rows?.[0]?.reg);
}

export async function hasAnyShowtimes(trx, movieId) {
  if (!(await hasShowtimesTable(trx))) return false;
  const row = await trx('showtimes').select('id').where({ movie_id: movieId }).first();
  return Boolean(row);
}

export async function hasFutureActiveShowtimes(trx, movieId) {
  if (!(await hasShowtimesTable(trx))) return false;
  const row = await trx('showtimes')
    .select('id')
    .where({ movie_id: movieId })
    .whereIn('status', ['draft', 'on_sale'])
    .whereRaw('start_at > CURRENT_TIMESTAMP')
    .first();
  return Boolean(row);
}

export async function deleteMovie(trx, id) {
  return trx('movies').where({ id }).del();
}
