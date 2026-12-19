export async function up(knex) {
  await knex.raw(`
    CREATE TABLE movies (
      id uuid CONSTRAINT pk_movies PRIMARY KEY,
      title text NOT NULL CONSTRAINT ck_movies_title CHECK (btrim(title) <> ''),
      slug text NOT NULL CONSTRAINT uq_movies_slug UNIQUE
        CONSTRAINT ck_movies_slug CHECK (slug <> '' AND slug = lower(btrim(slug))),
      synopsis text,
      duration_minutes integer NOT NULL CONSTRAINT ck_movies_duration CHECK (duration_minutes > 0),
      director text,
      cast_names text[] NOT NULL DEFAULT ARRAY[]::text[],
      poster_url text,
      trailer_url text,
      age_rating text,
      release_date date,
      status text NOT NULL CONSTRAINT ck_movies_status CHECK (status IN ('now_showing', 'coming_soon', 'hidden')),
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE genres (
      id uuid CONSTRAINT pk_genres PRIMARY KEY,
      name text NOT NULL CONSTRAINT ck_genres_name CHECK (btrim(name) <> ''),
      slug text NOT NULL CONSTRAINT uq_genres_slug UNIQUE
        CONSTRAINT ck_genres_slug CHECK (slug <> '' AND slug = lower(btrim(slug))),
      created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE UNIQUE INDEX uq_genres_name_normalized ON genres (lower(btrim(name)));
  `);
}

export async function down(knex) {
  await knex.schema.dropTable('genres').dropTable('movies');
}
