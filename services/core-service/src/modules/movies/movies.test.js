import { describe, expect, it, vi } from 'vitest';
import { OpenAPIRegistry, OpenApiGeneratorV31 } from '@asteasolutions/zod-to-openapi';
import {
  CatalogHttpError,
  escapeLikeLiteral,
  isValidCalendarDate,
  isValidHttpUrl,
  validateBody,
  validateQuery,
} from './catalog-http.js';
import { createAdminMoviesRouter } from './movies.routes.js';
import {
  createMovieBodySchema,
  listAdminMoviesQuerySchema,
  listPublicMoviesQuerySchema,
  patchMovieBodySchema,
  registerAdminMovieOpenApi,
  registerPublicMovieOpenApi,
  suggestMoviesQuerySchema,
} from './movies.schema.js';
import {
  createMoviesService,
  toMovieAdminDto,
  toMovieDetailDto,
  toMovieSummaryDto,
} from './movies.service.js';

const movieId = '10000000-0000-4000-8000-000000000001';
const genreId = '20000000-0000-4000-8000-000000000001';

const sampleRow = {
  id: movieId,
  title: 'Chuyến tàu cuối cùng',
  slug: 'chuyen-tau-cuoi-cung',
  synopsis: 'Nội dung phim mẫu',
  duration_minutes: 120,
  director: 'Đạo diễn mẫu',
  cast_names: ['Diễn viên A'],
  poster_url: 'https://example.com/poster.jpg',
  backdrop_url: '/reference-medi-cine/backdrops/example.webp',
  trailer_url: null,
  age_rating: 'T13',
  release_date: '2026-12-01',
  status: 'now_showing',
  created_at: new Date('2026-12-01T00:00:00.000Z'),
  updated_at: new Date('2026-12-02T00:00:00.000Z'),
};

function makeFakeDb() {
  return {
    async transaction(fn) {
      return fn({});
    },
  };
}

describe('Movies module unit tests', () => {
  it('escapes LIKE special characters literally', () => {
    expect(escapeLikeLiteral('100%_test\\x')).toBe('100\\%\\_test\\\\x');
  });

  it('validates real calendar dates and HTTP(S) URLs strictly', () => {
    expect(isValidCalendarDate('2026-12-01')).toBe(true);
    expect(isValidCalendarDate('2026-02-29')).toBe(false);
    expect(isValidCalendarDate('2024-02-29')).toBe(true);
    expect(isValidCalendarDate('2026-13-01')).toBe(false);

    expect(isValidHttpUrl('https://example.com/poster.jpg')).toBe(true);
    expect(isValidHttpUrl('http://cdn.example.com/a.png')).toBe(true);
    expect(isValidHttpUrl('javascript:alert(1)')).toBe(false);
    expect(isValidHttpUrl('ftp://example.com/a.jpg')).toBe(false);
  });

  it('parses public movie query defaults, treats blank q as omitted, and rejects status=hidden', () => {
    expect(validateQuery(listPublicMoviesQuerySchema, { q: '   ' })).toEqual({
      q: undefined,
      status: undefined,
      genreId: undefined,
      page: 1,
      pageSize: 20,
      sort: 'releaseDate',
      order: 'desc',
    });

    try {
      validateQuery(listPublicMoviesQuerySchema, { status: 'hidden' });
      expect.unreachable('should fail');
    } catch (err) {
      expect(err).toMatchObject({ status: 400, code: 'INVALID_REQUEST' });
    }
  });

  it('validates suggestions query min length 2 and max limit 10', () => {
    expect(validateQuery(suggestMoviesQuerySchema, { q: '  Chuyến  ' })).toEqual({
      q: 'Chuyến',
      limit: 8,
    });
    for (const bad of [{}, { q: 'a' }, { q: '  a  ' }, { q: 'ab', limit: '11' }]) {
      expect(() => validateQuery(suggestMoviesQuerySchema, bad)).toThrow(CatalogHttpError);
    }
  });

  it('allows status=hidden and updatedAt/createdAt sorting on admin movies query', () => {
    const query = validateQuery(listAdminMoviesQuerySchema, {
      status: 'hidden',
      sort: 'createdAt',
      order: 'asc',
    });
    expect(query).toMatchObject({
      status: 'hidden',
      sort: 'createdAt',
      order: 'asc',
      page: 1,
      pageSize: 20,
    });
  });

  it('validates MovieCreate defaults, rejects duplicate castNames/genreIds, unknown fields, and invalid duration', () => {
    const parsed = validateBody(createMovieBodySchema, {
      title: '  Phim mới  ',
      slug: 'phim-moi',
      durationMinutes: 105,
      status: 'coming_soon',
    });
    expect(parsed).toEqual({
      title: 'Phim mới',
      slug: 'phim-moi',
      durationMinutes: 105,
      status: 'coming_soon',
      synopsis: null,
      director: null,
      castNames: [],
      posterUrl: null,
      backdropUrl: null,
      trailerUrl: null,
      ageRating: null,
      releaseDate: null,
      genreIds: [],
    });

    for (const invalid of [
      { title: 'A', slug: 'a', durationMinutes: 0, status: 'now_showing' },
      {
        title: 'A',
        slug: 'a',
        durationMinutes: 90,
        status: 'now_showing',
        castNames: ['X', 'X'],
      },
      {
        title: 'A',
        slug: 'a',
        durationMinutes: 90,
        status: 'now_showing',
        genreIds: [genreId, genreId],
      },
      {
        title: 'A',
        slug: 'a',
        durationMinutes: 90,
        status: 'now_showing',
        createdAt: '2026-12-01T00:00:00.000Z',
      },
    ]) {
      try {
        validateBody(createMovieBodySchema, invalid);
        expect.unreachable('should fail');
      } catch (err) {
        expect(err).toMatchObject({ status: 422, code: 'VALIDATION_ERROR' });
      }
    }
  });

  it('validates MoviePatch rejects empty {} and allows clearing nullable fields with null', () => {
    expect(() => validateBody(patchMovieBodySchema, {})).toThrow(CatalogHttpError);
    expect(
      patchMovieBodySchema.safeParse({ backdropUrl: 'https://example.com/backdrop.jpg' }).success,
    ).toBe(true);
    expect(
      patchMovieBodySchema.safeParse({ backdropUrl: '//example.com/backdrop.jpg' }).success,
    ).toBe(false);
    expect(patchMovieBodySchema.parse({ backdropUrl: null })).toEqual({ backdropUrl: null });
    expect(validateBody(patchMovieBodySchema, { trailerUrl: null, genreIds: [] })).toEqual({
      trailerUrl: null,
      genreIds: [],
    });
  });

  it('keeps strict DTO allowlists across summary, detail and admin views', () => {
    const genres = [{ id: genreId, name: 'Hành động', slug: 'hanh-dong', created_at: new Date() }];
    const summary = toMovieSummaryDto(sampleRow, genres);
    expect(Object.keys(summary).sort()).toEqual([
      'ageRating',
      'backdropUrl',
      'durationMinutes',
      'genres',
      'id',
      'posterUrl',
      'releaseDate',
      'slug',
      'status',
      'title',
    ]);
    expect(summary.backdropUrl).toBe('/reference-medi-cine/backdrops/example.webp');
    expect(summary).not.toHaveProperty('createdAt');
    expect(summary).not.toHaveProperty('synopsis');

    const detail = toMovieDetailDto(sampleRow, genres);
    expect(detail).not.toHaveProperty('createdAt');
    expect(detail.castNames).toEqual(['Diễn viên A']);

    const admin = toMovieAdminDto(sampleRow, genres);
    expect(admin.createdAt).toBe('2026-12-01T00:00:00.000Z');
    expect(admin.updatedAt).toBe('2026-12-02T00:00:00.000Z');
  });

  it('hides hidden movies behind 404 on public getPublicMovie', async () => {
    const moviesRepository = {
      findMovieById: vi.fn().mockResolvedValue({ ...sampleRow, status: 'hidden' }),
    };
    const service = createMoviesService({ database: makeFakeDb(), moviesRepository });
    await expect(service.getPublicMovie(movieId)).rejects.toMatchObject({
      status: 404,
      code: 'RESOURCE_NOT_FOUND',
    });
  });

  it('blocks changing durationMinutes/slug or hiding movie when showtimes exist (409 MOVIE_IN_USE)', async () => {
    const moviesRepository = {
      findMovieById: vi.fn().mockResolvedValue(sampleRow),
      hasAnyShowtimes: vi.fn().mockResolvedValue(true),
      hasFutureActiveShowtimes: vi.fn().mockResolvedValue(true),
    };
    const service = createMoviesService({ database: makeFakeDb(), moviesRepository });

    await expect(service.patchMovie(movieId, { durationMinutes: 130 })).rejects.toMatchObject({
      status: 409,
      code: 'MOVIE_IN_USE',
    });
    await expect(service.patchMovie(movieId, { slug: 'slug-moi' })).rejects.toMatchObject({
      status: 409,
      code: 'MOVIE_IN_USE',
    });
    await expect(service.patchMovie(movieId, { status: 'hidden' })).rejects.toMatchObject({
      status: 409,
      code: 'MOVIE_IN_USE',
    });
  });

  it('enforces DELETE movie policy: non-hidden -> MOVIE_DELETE_NOT_ALLOWED, referenced -> MOVIE_IN_USE', async () => {
    const moviesRepoVisible = {
      findMovieById: vi.fn().mockResolvedValue({ ...sampleRow, status: 'now_showing' }),
    };
    const serviceVisible = createMoviesService({
      database: makeFakeDb(),
      moviesRepository: moviesRepoVisible,
    });
    await expect(serviceVisible.deleteMovie(movieId)).rejects.toMatchObject({
      status: 409,
      code: 'MOVIE_DELETE_NOT_ALLOWED',
    });

    const moviesRepoLinked = {
      findMovieById: vi.fn().mockResolvedValue({ ...sampleRow, status: 'hidden' }),
      hasMovieGenres: vi.fn().mockResolvedValue(true),
      hasAnyShowtimes: vi.fn().mockResolvedValue(false),
    };
    const serviceLinked = createMoviesService({
      database: makeFakeDb(),
      moviesRepository: moviesRepoLinked,
    });
    await expect(serviceLinked.deleteMovie(movieId)).rejects.toMatchObject({
      status: 409,
      code: 'MOVIE_IN_USE',
    });
  });

  it('rejects createMovie with unknown genreIds as 422 REFERENCE_INVALID', async () => {
    const genresRepository = {
      findGenresByIds: vi.fn().mockResolvedValue([]),
    };
    const moviesRepository = {
      insertMovie: vi.fn(),
    };
    const service = createMoviesService({
      database: makeFakeDb(),
      moviesRepository,
      genresRepository,
    });

    await expect(
      service.createMovie({
        title: 'Phim A',
        slug: 'phim-a',
        durationMinutes: 100,
        status: 'now_showing',
        synopsis: null,
        director: null,
        castNames: [],
        posterUrl: null,
        trailerUrl: null,
        ageRating: null,
        releaseDate: null,
        genreIds: [genreId],
      }),
    ).rejects.toMatchObject({
      status: 422,
      code: 'REFERENCE_INVALID',
    });
    expect(moviesRepository.insertMovie).not.toHaveBeenCalled();
  });

  it('refuses to build admin movies router without TV1 authenticate/authorize middlewares', () => {
    expect(() => createAdminMoviesRouter({ database: {} })).toThrow(
      'requires TV1 authenticate and authorize',
    );
  });

  it('registers valid OpenAPI 3.1 paths for public and admin movie endpoints', () => {
    const registry = new OpenAPIRegistry();
    registerPublicMovieOpenApi(registry);
    registerAdminMovieOpenApi(registry);
    const doc = new OpenApiGeneratorV31(registry.definitions).generateDocument({
      openapi: '3.1.0',
      info: { title: 'Test', version: '0.1.0' },
    });
    expect(doc.paths['/api/v1/movies']?.get?.operationId).toBe('listMovies');
    expect(doc.paths['/api/v1/movies/suggestions']?.get?.operationId).toBe('suggestMovies');
    expect(doc.paths['/api/v1/movies/{movieId}']?.get?.operationId).toBe('getMovie');
    expect(doc.paths['/api/v1/admin/movies']?.get?.operationId).toBe('listAdminMovies');
    expect(doc.paths['/api/v1/admin/movies']?.post?.operationId).toBe('createMovie');
    expect(doc.paths['/api/v1/admin/movies/{movieId}']?.patch?.operationId).toBe('patchMovie');
    expect(doc.paths['/api/v1/admin/movies/{movieId}']?.delete?.operationId).toBe('deleteMovie');
  });
});
