import { randomUUID } from 'node:crypto';
import * as defaultGenresRepo from '../genres/genres.repository.js';
import { toGenreDto } from '../genres/genres.service.js';
import { CatalogHttpError } from './catalog-http.js';
import { PUBLIC_MOVIE_STATUSES } from './movies.constants.js';
import * as defaultMoviesRepo from './movies.repository.js';

function formatCalendarDate(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value.slice(0, 10);
  if (value instanceof Date) {
    const year = value.getFullYear();
    const month = String(value.getMonth() + 1).padStart(2, '0');
    const day = String(value.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }
  return null;
}

function formatUtcTimestamp(value) {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

export function toMovieSummaryDto(row, genres = []) {
  return {
    id: row.id,
    title: row.title,
    slug: row.slug,
    durationMinutes: row.duration_minutes,
    posterUrl: row.poster_url ?? null,
    backdropUrl: row.backdrop_url ?? null,
    ageRating: row.age_rating ?? null,
    releaseDate: formatCalendarDate(row.release_date),
    status: row.status,
    genres: genres.map(toGenreDto),
  };
}

export function toMovieDetailDto(row, genres = []) {
  return {
    ...toMovieSummaryDto(row, genres),
    synopsis: row.synopsis ?? null,
    director: row.director ?? null,
    castNames: Array.isArray(row.cast_names) ? row.cast_names : [],
    trailerUrl: row.trailer_url ?? null,
  };
}

export function toMovieAdminDto(row, genres = []) {
  return {
    ...toMovieDetailDto(row, genres),
    createdAt: formatUtcTimestamp(row.created_at),
    updatedAt: formatUtcTimestamp(row.updated_at),
  };
}

export function toMovieSuggestionDto(row) {
  return {
    id: row.id,
    title: row.title,
    slug: row.slug,
    posterUrl: row.poster_url ?? null,
    backdropUrl: row.backdrop_url ?? null,
  };
}

function mapMovieDbError(error) {
  if (error?.code === '23505' && error.constraint === 'uq_movies_slug') {
    return new CatalogHttpError({
      status: 409,
      code: 'SLUG_CONFLICT',
      message: 'Slug phim đã tồn tại.',
    });
  }
  if (error?.code === '23503') {
    if (error.constraint === 'fk_movie_genres_genre') {
      return new CatalogHttpError({
        status: 422,
        code: 'REFERENCE_INVALID',
        message: 'Thể loại tham chiếu không tồn tại.',
        details: [{ path: 'genreIds', issue: 'Một hoặc nhiều thể loại không tồn tại.' }],
      });
    }
    if (error.constraint === 'fk_movie_genres_movie' || error.constraint === 'fk_showtimes_movie') {
      return new CatalogHttpError({
        status: 409,
        code: 'MOVIE_IN_USE',
        message: 'Phim đang được sử dụng nên chưa thể thực hiện thay đổi này.',
      });
    }
  }
  return error;
}

async function assertGenresExist(trx, genresRepo, genreIds) {
  if (!genreIds || genreIds.length === 0) return;
  const found = await genresRepo.findGenresByIds(trx, genreIds);
  if (found.length !== genreIds.length) {
    throw new CatalogHttpError({
      status: 422,
      code: 'REFERENCE_INVALID',
      message: 'Thể loại tham chiếu không tồn tại.',
      details: [{ path: 'genreIds', issue: 'Một hoặc nhiều thể loại không tồn tại.' }],
    });
  }
}

export function createMoviesService({
  database,
  moviesRepository = defaultMoviesRepo,
  genresRepository = defaultGenresRepo,
} = {}) {
  return {
    async listPublicMovies(query) {
      const { items, genresByMovieId, totalItems } = await moviesRepository.listMovies(database, {
        ...query,
        statuses: PUBLIC_MOVIE_STATUSES,
      });
      return {
        items: items.map((row) => toMovieSummaryDto(row, genresByMovieId.get(row.id) ?? [])),
        page: query.page,
        pageSize: query.pageSize,
        totalItems,
      };
    },

    async suggestMovies(query) {
      const rows = await moviesRepository.suggestMovies(database, {
        q: query.q,
        limit: query.limit,
        statuses: PUBLIC_MOVIE_STATUSES,
      });
      return {
        items: rows.map(toMovieSuggestionDto),
        limit: query.limit,
      };
    },

    async getPublicMovie(movieId) {
      const row = await moviesRepository.findMovieById(database, movieId);
      if (!row || !PUBLIC_MOVIE_STATUSES.includes(row.status)) {
        throw new CatalogHttpError({
          status: 404,
          code: 'RESOURCE_NOT_FOUND',
          message: 'Không tìm thấy tài nguyên.',
        });
      }
      const genresMap = await moviesRepository.loadGenresByMovieIds(database, [row.id]);
      return toMovieDetailDto(row, genresMap.get(row.id) ?? []);
    },

    async listAdminMovies(query) {
      const { items, genresByMovieId, totalItems } = await moviesRepository.listMovies(
        database,
        query,
      );
      return {
        items: items.map((row) => toMovieAdminDto(row, genresByMovieId.get(row.id) ?? [])),
        page: query.page,
        pageSize: query.pageSize,
        totalItems,
      };
    },

    async getAdminMovie(movieId) {
      const row = await moviesRepository.findMovieById(database, movieId);
      if (!row) {
        throw new CatalogHttpError({
          status: 404,
          code: 'RESOURCE_NOT_FOUND',
          message: 'Không tìm thấy tài nguyên.',
        });
      }
      const genresMap = await moviesRepository.loadGenresByMovieIds(database, [row.id]);
      return toMovieAdminDto(row, genresMap.get(row.id) ?? []);
    },

    async createMovie(input) {
      try {
        return await database.transaction(async (trx) => {
          await assertGenresExist(trx, genresRepository, input.genreIds);

          const movieRow = await moviesRepository.insertMovie(trx, {
            id: randomUUID(),
            title: input.title,
            slug: input.slug,
            synopsis: input.synopsis,
            duration_minutes: input.durationMinutes,
            director: input.director,
            cast_names: input.castNames,
            poster_url: input.posterUrl,
            backdrop_url: input.backdropUrl,
            trailer_url: input.trailerUrl,
            age_rating: input.ageRating,
            release_date: input.releaseDate,
            status: input.status,
          });

          if (input.genreIds.length > 0) {
            await moviesRepository.replaceMovieGenres(trx, movieRow.id, input.genreIds);
          }

          const genresMap = await moviesRepository.loadGenresByMovieIds(trx, [movieRow.id]);
          return toMovieAdminDto(movieRow, genresMap.get(movieRow.id) ?? []);
        });
      } catch (error) {
        throw mapMovieDbError(error);
      }
    },

    async patchMovie(movieId, input) {
      try {
        return await database.transaction(async (trx) => {
          const existing = await moviesRepository.findMovieById(trx, movieId, { forUpdate: true });
          if (!existing) {
            throw new CatalogHttpError({
              status: 404,
              code: 'RESOURCE_NOT_FOUND',
              message: 'Không tìm thấy tài nguyên.',
            });
          }

          const durationChanged =
            input.durationMinutes !== undefined &&
            input.durationMinutes !== existing.duration_minutes;
          const slugChanged = input.slug !== undefined && input.slug !== existing.slug;
          if (durationChanged || slugChanged) {
            const referencedByShowtime = await moviesRepository.hasAnyShowtimes(trx, movieId);
            if (referencedByShowtime) {
              throw new CatalogHttpError({
                status: 409,
                code: 'MOVIE_IN_USE',
                message: 'Phim đang được sử dụng nên chưa thể thực hiện thay đổi này.',
              });
            }
          }

          if (input.status === 'hidden' && existing.status !== 'hidden') {
            const hasActiveFuture = await moviesRepository.hasFutureActiveShowtimes(trx, movieId);
            if (hasActiveFuture) {
              throw new CatalogHttpError({
                status: 409,
                code: 'MOVIE_IN_USE',
                message: 'Phim đang được sử dụng nên chưa thể thực hiện thay đổi này.',
              });
            }
          }

          if (input.genreIds !== undefined) {
            await assertGenresExist(trx, genresRepository, input.genreIds);
          }

          const updated = await moviesRepository.updateMovie(trx, movieId, input);
          if (input.genreIds !== undefined) {
            await moviesRepository.replaceMovieGenres(trx, movieId, input.genreIds);
          }

          const genresMap = await moviesRepository.loadGenresByMovieIds(trx, [movieId]);
          return toMovieAdminDto(updated, genresMap.get(movieId) ?? []);
        });
      } catch (error) {
        throw mapMovieDbError(error);
      }
    },

    async deleteMovie(movieId) {
      try {
        await database.transaction(async (trx) => {
          const existing = await moviesRepository.findMovieById(trx, movieId, { forUpdate: true });
          if (!existing) {
            throw new CatalogHttpError({
              status: 404,
              code: 'RESOURCE_NOT_FOUND',
              message: 'Không tìm thấy tài nguyên.',
            });
          }

          if (existing.status !== 'hidden') {
            throw new CatalogHttpError({
              status: 409,
              code: 'MOVIE_DELETE_NOT_ALLOWED',
              message: 'Chỉ được xóa phim ở trạng thái ẩn và không còn tham chiếu.',
            });
          }

          const [hasGenres, hasShowtimes] = await Promise.all([
            moviesRepository.hasMovieGenres(trx, movieId),
            moviesRepository.hasAnyShowtimes(trx, movieId),
          ]);
          if (hasGenres || hasShowtimes) {
            throw new CatalogHttpError({
              status: 409,
              code: 'MOVIE_IN_USE',
              message: 'Phim đang được sử dụng nên chưa thể thực hiện thay đổi này.',
            });
          }

          await moviesRepository.deleteMovie(trx, movieId);
        });
      } catch (error) {
        throw mapMovieDbError(error);
      }
    },
  };
}
