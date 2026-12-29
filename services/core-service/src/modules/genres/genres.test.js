import { describe, expect, it, vi } from 'vitest';
import { OpenAPIRegistry, OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi';
import {
  CatalogHttpError,
  validateBody,
  validateParams,
  validateQuery,
} from '../movies/catalog-http.js';
import { createAdminGenresRouter } from './genres.routes.js';
import {
  createGenreBodySchema,
  genreIdParamsSchema,
  listGenresQuerySchema,
  patchGenreBodySchema,
  registerAdminGenreOpenApi,
  registerPublicGenreOpenApi,
} from './genres.schema.js';
import { createGenresService, toGenreDto } from './genres.service.js';

const validUuid = '20000000-0000-4000-8000-000000000001';

describe('Genres module unit tests', () => {
  it('applies default pagination and sort for GET /genres', () => {
    const query = validateQuery(listGenresQuerySchema, {});
    expect(query).toEqual({ page: 1, pageSize: 20, sort: 'name', order: 'asc' });
  });

  it('rejects pageSize > 100, unknown query key, and duplicate query key with 400 INVALID_REQUEST', () => {
    expect(() => validateQuery(listGenresQuerySchema, { pageSize: '101' })).toThrow(
      CatalogHttpError,
    );
    try {
      validateQuery(listGenresQuerySchema, { pageSize: '101' });
    } catch (err) {
      expect(err).toMatchObject({ status: 400, code: 'INVALID_REQUEST' });
      expect(err.details[0].path).toBe('pageSize');
    }

    expect(() => validateQuery(listGenresQuerySchema, { extra: '1' })).toThrow(CatalogHttpError);
    expect(() => validateQuery(listGenresQuerySchema, { page: ['1', '2'] })).toThrow(
      CatalogHttpError,
    );
  });

  it('validates genreId UUID param and rejects malformed UUID with 400', () => {
    expect(validateParams(genreIdParamsSchema, { genreId: validUuid })).toEqual({
      genreId: validUuid,
    });
    try {
      validateParams(genreIdParamsSchema, { genreId: 'not-a-uuid' });
    } catch (err) {
      expect(err).toMatchObject({ status: 400, code: 'INVALID_REQUEST' });
    }
  });

  it('validates GenreCreate trims name and rejects uppercase slug or unknown fields with 422', () => {
    const created = validateBody(createGenreBodySchema, {
      name: '  Hành động  ',
      slug: 'hanh-dong',
    });
    expect(created).toEqual({ name: 'Hành động', slug: 'hanh-dong' });

    for (const invalid of [
      { name: '   ', slug: 'hanh-dong' },
      { name: 'Hành động', slug: 'Hanh-Dong' },
      { name: 'Hành động', slug: 'hanh-dong', id: validUuid },
    ]) {
      try {
        validateBody(createGenreBodySchema, invalid);
        expect.unreachable('should fail');
      } catch (err) {
        expect(err).toMatchObject({ status: 422, code: 'VALIDATION_ERROR' });
      }
    }
  });

  it('rejects empty {} and null values on GenrePatch with 422', () => {
    for (const body of [{}, { name: null }, { slug: null }]) {
      try {
        validateBody(patchGenreBodySchema, body);
        expect.unreachable('should fail');
      } catch (err) {
        expect(err).toMatchObject({ status: 422, code: 'VALIDATION_ERROR' });
      }
    }
  });

  it('strips internal timestamps in toGenreDto allowlist', () => {
    const dto = toGenreDto({
      id: validUuid,
      name: 'Hành động',
      slug: 'hanh-dong',
      created_at: new Date(),
      updated_at: new Date(),
    });
    expect(dto).toEqual({ id: validUuid, name: 'Hành động', slug: 'hanh-dong' });
  });

  it('maps PostgreSQL slug and normalized name unique conflicts to 409', async () => {
    const repo = {
      insertGenre: vi
        .fn()
        .mockRejectedValueOnce({ code: '23505', constraint: 'uq_genres_slug' })
        .mockRejectedValueOnce({ code: '23505', constraint: 'uq_genres_name_normalized' }),
    };
    const service = createGenresService({ database: {}, repository: repo });

    await expect(service.createGenre({ name: 'A', slug: 'a' })).rejects.toMatchObject({
      status: 409,
      code: 'SLUG_CONFLICT',
    });
    await expect(service.createGenre({ name: 'a', slug: 'b' })).rejects.toMatchObject({
      status: 409,
      code: 'GENRE_NAME_CONFLICT',
    });
  });

  it('returns 404 RESOURCE_NOT_FOUND when patching or deleting missing genre', async () => {
    const repo = { findGenreById: vi.fn().mockResolvedValue(null) };
    const service = createGenresService({ database: {}, repository: repo });

    await expect(service.patchGenre(validUuid, { name: 'Mới' })).rejects.toMatchObject({
      status: 404,
      code: 'RESOURCE_NOT_FOUND',
    });
    await expect(service.deleteGenre(validUuid)).rejects.toMatchObject({
      status: 404,
      code: 'RESOURCE_NOT_FOUND',
    });
  });

  it('blocks deleting a genre linked to movies with 409 GENRE_IN_USE (precheck and FK race)', async () => {
    const repoPrecheck = {
      findGenreById: vi.fn().mockResolvedValue({ id: validUuid, name: 'A', slug: 'a' }),
      hasMovieLinks: vi.fn().mockResolvedValue(true),
      deleteGenre: vi.fn(),
    };
    const servicePrecheck = createGenresService({ database: {}, repository: repoPrecheck });
    await expect(servicePrecheck.deleteGenre(validUuid)).rejects.toMatchObject({
      status: 409,
      code: 'GENRE_IN_USE',
    });
    expect(repoPrecheck.deleteGenre).not.toHaveBeenCalled();

    const repoRace = {
      findGenreById: vi.fn().mockResolvedValue({ id: validUuid, name: 'A', slug: 'a' }),
      hasMovieLinks: vi.fn().mockResolvedValue(false),
      deleteGenre: vi
        .fn()
        .mockRejectedValue({ code: '23503', constraint: 'fk_movie_genres_genre' }),
    };
    const serviceRace = createGenresService({ database: {}, repository: repoRace });
    await expect(serviceRace.deleteGenre(validUuid)).rejects.toMatchObject({
      status: 409,
      code: 'GENRE_IN_USE',
    });
  });

  it('refuses to build admin genres router without TV1 authenticate/authorize middlewares', () => {
    expect(() => createAdminGenresRouter({ database: {} })).toThrow(
      'requires TV1 authenticate and authorize',
    );
  });

  it('registers valid OpenAPI 3.1 paths for public and admin genre endpoints', () => {
    const registry = new OpenAPIRegistry();
    registerPublicGenreOpenApi(registry);
    registerAdminGenreOpenApi(registry);
    const doc = new OpenApiGeneratorV31(registry.definitions).generateDocument({
      openapi: '3.1.0',
      info: { title: 'Test', version: '0.1.0' },
    });
    expect(doc.paths['/api/v1/genres']?.get?.operationId).toBe('listGenres');
    expect(doc.paths['/api/v1/admin/genres']?.post?.operationId).toBe('createGenre');
    expect(doc.paths['/api/v1/admin/genres/{genreId}']?.patch?.operationId).toBe('patchGenre');
    expect(doc.paths['/api/v1/admin/genres/{genreId}']?.delete?.operationId).toBe('deleteGenre');
  });
});
