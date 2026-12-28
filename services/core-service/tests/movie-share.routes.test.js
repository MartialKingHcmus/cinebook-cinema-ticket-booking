import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { renderMovieShareHtml } from '@cinebook/contracts/movie-share-html';
import { createApp } from '../src/app.js';
import { CatalogHttpError } from '../src/modules/movies/catalog-http.js';
import { createPublicShareMoviesRouter } from '../src/modules/movies/movies-share.routes.js';
import express from 'express';

const WEB_ORIGIN = 'https://cinebook.example.test';
const VALID_MOVIE_ID = '10000000-0000-4000-8000-000000000001';

describe('Public SSR movie share route (/share/movies/:movieId)', () => {
  it('returns 200 UTF-8 HTML, security headers, strict allowlisted DTO, and ignores spoofed Host headers', async () => {
    const captureRenderer = vi.fn(({ movie, canonicalUrl, movieUrl }) =>
      renderMovieShareHtml({ movie, canonicalUrl, movieUrl }),
    );
    const service = {
      getPublicMovie: vi.fn(async (id) => ({
        id,
        title: 'Phim Thử Nghiệm <script>alert(1)</script>',
        slug: 'internal-slug-must-not-pass',
        synopsis: 'Mô tả & chi tiết "đặc biệt"',
        durationMinutes: 125,
        posterUrl: 'https://cdn.example/poster.jpg',
        ageRating: 'T16',
        releaseDate: '2026-12-25',
        status: 'now_showing',
        director: 'Internal Director',
        castNames: ['Actor A'],
        trailerUrl: 'https://cdn.example/trailer.mp4',
        genres: [{ id: '20000000-0000-4000-8000-000000000001', name: 'Hành động', slug: 'x' }],
      })),
    };

    const app = express();
    app.use(
      '/share/movies',
      createPublicShareMoviesRouter({
        webOrigin: `${WEB_ORIGIN}/ignored-path`,
        service,
        renderMovieShareHtml: captureRenderer,
      }),
    );

    const res = await request(app)
      .get(`/share/movies/${VALID_MOVIE_ID}`)
      .set('Host', 'evil.attacker.test')
      .set('X-Forwarded-Host', 'phishing.attacker.test');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/html; charset=utf-8/i);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");

    expect(captureRenderer).toHaveBeenCalledTimes(1);
    const passed = captureRenderer.mock.calls[0][0];
    expect(passed.canonicalUrl).toBe(`${WEB_ORIGIN}/share/movies/${VALID_MOVIE_ID}`);
    expect(passed.movieUrl).toBe(`${WEB_ORIGIN}/movies/${VALID_MOVIE_ID}`);
    expect(Object.keys(passed.movie).sort()).toEqual([
      'durationMinutes',
      'genres',
      'id',
      'releaseDate',
      'synopsis',
      'title',
    ]);
    expect(passed.movie.genres).toEqual([
      { id: '20000000-0000-4000-8000-000000000001', name: 'Hành động' },
    ]);
    expect(res.text).not.toContain('evil.attacker.test');
    expect(res.text).not.toContain('phishing.attacker.test');
    expect(res.text).not.toContain('<script>');
    expect(res.text).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('returns 400 HTML for invalid UUID without querying the database', async () => {
    const getPublicMovie = vi.fn();
    const app = createApp({
      database: { raw: async () => [] },
      settings: { webOrigin: WEB_ORIGIN },
    });
    const isolatedApp = express();
    isolatedApp.use(
      '/share/movies',
      createPublicShareMoviesRouter({ webOrigin: WEB_ORIGIN, service: { getPublicMovie } }),
    );

    const res = await request(isolatedApp).get('/share/movies/not-a-valid-uuid');
    expect(res.status).toBe(400);
    expect(res.headers['content-type']).toMatch(/^text\/html; charset=utf-8/i);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(getPublicMovie).not.toHaveBeenCalled();

    const appInvalid = await request(app).get('/share/movies/not-a-valid-uuid');
    expect(appInvalid.status).toBe(400);
    expect(appInvalid.headers['content-type']).toMatch(/^text\/html; charset=utf-8/i);
  });

  it('returns 404 HTML when movie is missing or non-public (hidden)', async () => {
    const isolatedApp = express();
    isolatedApp.use(
      '/share/movies',
      createPublicShareMoviesRouter({
        webOrigin: WEB_ORIGIN,
        service: {
          getPublicMovie: vi.fn(async () => {
            throw new CatalogHttpError({
              status: 404,
              code: 'RESOURCE_NOT_FOUND',
              message: 'Không tìm thấy tài nguyên.',
            });
          }),
        },
      }),
    );

    const res = await request(isolatedApp).get(`/share/movies/${VALID_MOVIE_ID}`);
    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toMatch(/^text\/html; charset=utf-8/i);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.text).toContain('<!doctype html>');
    expect(res.text).toContain('Không tìm thấy phim');
  });
});
