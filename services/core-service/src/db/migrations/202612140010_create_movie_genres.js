export async function up(knex) {
  await knex.raw(`
    CREATE TABLE movie_genres (
      movie_id uuid NOT NULL,
      genre_id uuid NOT NULL,
      CONSTRAINT pk_movie_genres PRIMARY KEY (movie_id, genre_id),
      CONSTRAINT fk_movie_genres_movie FOREIGN KEY (movie_id) REFERENCES movies (id)
        ON DELETE RESTRICT ON UPDATE NO ACTION,
      CONSTRAINT fk_movie_genres_genre FOREIGN KEY (genre_id) REFERENCES genres (id)
        ON DELETE RESTRICT ON UPDATE NO ACTION
    )
  `);
}

export async function down(knex) {
  await knex.schema.dropTable('movie_genres');
}
