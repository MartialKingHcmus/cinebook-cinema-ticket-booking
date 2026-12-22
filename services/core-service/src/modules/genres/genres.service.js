import { randomUUID } from 'node:crypto';
import { CatalogHttpError } from '../movies/catalog-http.js';
import * as defaultRepo from './genres.repository.js';

export function toGenreDto(row) {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
  };
}

function mapGenreDbError(error) {
  if (error?.code === '23505') {
    if (error.constraint === 'uq_genres_slug') {
      return new CatalogHttpError({
        status: 409,
        code: 'SLUG_CONFLICT',
        message: 'Slug thể loại đã tồn tại.',
      });
    }
    if (error.constraint === 'uq_genres_name_normalized') {
      return new CatalogHttpError({
        status: 409,
        code: 'GENRE_NAME_CONFLICT',
        message: 'Tên thể loại đã tồn tại.',
      });
    }
  }
  if (error?.code === '23503' && error.constraint === 'fk_movie_genres_genre') {
    return new CatalogHttpError({
      status: 409,
      code: 'GENRE_IN_USE',
      message: 'Thể loại đang được sử dụng.',
    });
  }
  return error;
}

export function createGenresService({ database, repository = defaultRepo } = {}) {
  return {
    async listGenres(query) {
      const { items, totalItems } = await repository.listGenres(database, query);
      return {
        items: items.map(toGenreDto),
        page: query.page,
        pageSize: query.pageSize,
        totalItems,
      };
    },

    async createGenre(input) {
      try {
        const created = await repository.insertGenre(database, {
          id: randomUUID(),
          name: input.name,
          slug: input.slug,
        });
        return toGenreDto(created);
      } catch (error) {
        throw mapGenreDbError(error);
      }
    },

    async patchGenre(genreId, input) {
      const existing = await repository.findGenreById(database, genreId);
      if (!existing) {
        throw new CatalogHttpError({
          status: 404,
          code: 'RESOURCE_NOT_FOUND',
          message: 'Không tìm thấy tài nguyên.',
        });
      }
      try {
        const updated = await repository.updateGenre(database, genreId, input);
        if (!updated) {
          throw new CatalogHttpError({
            status: 404,
            code: 'RESOURCE_NOT_FOUND',
            message: 'Không tìm thấy tài nguyên.',
          });
        }
        return toGenreDto(updated);
      } catch (error) {
        throw mapGenreDbError(error);
      }
    },

    async deleteGenre(genreId) {
      const existing = await repository.findGenreById(database, genreId);
      if (!existing) {
        throw new CatalogHttpError({
          status: 404,
          code: 'RESOURCE_NOT_FOUND',
          message: 'Không tìm thấy tài nguyên.',
        });
      }
      const inUse = await repository.hasMovieLinks(database, genreId);
      if (inUse) {
        throw new CatalogHttpError({
          status: 409,
          code: 'GENRE_IN_USE',
          message: 'Thể loại đang được sử dụng.',
        });
      }
      try {
        const deletedCount = await repository.deleteGenre(database, genreId);
        if (deletedCount === 0) {
          throw new CatalogHttpError({
            status: 404,
            code: 'RESOURCE_NOT_FOUND',
            message: 'Không tìm thấy tài nguyên.',
          });
        }
      } catch (error) {
        throw mapGenreDbError(error);
      }
    },
  };
}
