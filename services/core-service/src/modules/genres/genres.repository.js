const SORT_COLUMN_MAP = {
  name: 'name',
};

const GENRE_COLUMNS = ['id', 'name', 'slug'];

export async function listGenres(db, { page, pageSize, sort, order }) {
  const sortColumn = SORT_COLUMN_MAP[sort] ?? 'name';
  const direction = order === 'desc' ? 'desc' : 'asc';
  const offset = (page - 1) * pageSize;

  const [{ count }] = await db('genres').count('* as count');
  const totalItems = Number(count);

  const items = await db('genres')
    .select(GENRE_COLUMNS)
    .orderBy([
      { column: sortColumn, order: direction },
      { column: 'id', order: direction },
    ])
    .limit(pageSize)
    .offset(offset);

  return { items, totalItems };
}

export async function findGenreById(db, id) {
  return db('genres').select(GENRE_COLUMNS).where({ id }).first();
}

export async function findGenresByIds(db, ids) {
  if (ids.length === 0) return [];
  return db('genres').select(GENRE_COLUMNS).whereIn('id', ids);
}

export async function insertGenre(db, { id, name, slug }) {
  const [row] = await db('genres').insert({ id, name, slug }).returning(GENRE_COLUMNS);
  return row;
}

export async function updateGenre(db, id, patch) {
  const updateFields = { updated_at: db.fn.now() };
  if (patch.name !== undefined) updateFields.name = patch.name;
  if (patch.slug !== undefined) updateFields.slug = patch.slug;

  const [row] = await db('genres').where({ id }).update(updateFields).returning(GENRE_COLUMNS);
  return row ?? null;
}

export async function hasMovieLinks(db, genreId) {
  const row = await db('movie_genres').select('movie_id').where({ genre_id: genreId }).first();
  return Boolean(row);
}

export async function deleteGenre(db, id) {
  return db('genres').where({ id }).del();
}
