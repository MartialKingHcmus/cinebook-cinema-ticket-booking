import { Router } from 'express';
import { renderMovieShareHtml as defaultRenderMovieShareHtml } from '@cinebook/contracts/movie-share-html';
import { CatalogHttpError } from './catalog-http.js';
import { movieIdParamsSchema } from './movies.schema.js';
import { createMoviesService } from './movies.service.js';

const SHARE_HTML_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

function applyShareSecurityHeaders(res) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Content-Security-Policy', SHARE_HTML_CSP);
  res.setHeader('Cache-Control', 'no-store');
}

function renderShareErrorHtml({ status, title, message }) {
  return `<!doctype html>
<html lang="vi">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${status} — ${title} — Cinebook</title>
  </head>
  <body>
    <main>
      <h1>${title}</h1>
      <p>${message}</p>
    </main>
  </body>
</html>`;
}

export function resolveConfiguredWebOrigin(webOrigin) {
  if (typeof webOrigin !== 'string' || webOrigin.trim() === '') {
    throw new Error('WEB_ORIGIN configuration is required for share movie URLs');
  }
  const parsed = new URL(webOrigin);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('WEB_ORIGIN must use http or https protocol');
  }
  return parsed.origin;
}

export function buildShareMovieUrls({ webOrigin, movieId }) {
  const origin = resolveConfiguredWebOrigin(webOrigin);
  const encodedId = encodeURIComponent(movieId);
  return {
    canonicalUrl: `${origin}/share/movies/${encodedId}`,
    movieUrl: `${origin}/movies/${encodedId}`,
  };
}

export function toMovieShareDto(publicMovie) {
  return Object.freeze({
    id: publicMovie.id,
    title: publicMovie.title,
    synopsis: publicMovie.synopsis ?? null,
    durationMinutes: publicMovie.durationMinutes,
    releaseDate: publicMovie.releaseDate ?? null,
    genres: Array.isArray(publicMovie.genres)
      ? Object.freeze(
          publicMovie.genres.map((genre) =>
            Object.freeze({
              id: genre.id,
              name: genre.name,
            }),
          ),
        )
      : Object.freeze([]),
  });
}

export function createPublicShareMoviesRouter({
  database,
  webOrigin = 'http://localhost:5173',
  service,
  renderMovieShareHtml = defaultRenderMovieShareHtml,
} = {}) {
  const trustedOrigin = resolveConfiguredWebOrigin(webOrigin);
  const resolvedService = service ?? createMoviesService({ database });
  const router = Router();

  const sendInvalidMovieId = (res) => {
    applyShareSecurityHeaders(res);
    return res.status(400).send(
      renderShareErrorHtml({
        status: 400,
        title: 'Mã phim không hợp lệ',
        message: 'Tham số movieId phải là UUID hợp lệ.',
      }),
    );
  };

  router.get('/', (_req, res) => sendInvalidMovieId(res));

  router.get('/:movieId', async (req, res, next) => {
    const parsedParams = movieIdParamsSchema.safeParse(req.params);
    if (!parsedParams.success) {
      return sendInvalidMovieId(res);
    }

    const { movieId } = parsedParams.data;
    try {
      const publicMovie = await resolvedService.getPublicMovie(movieId);
      const movie = toMovieShareDto(publicMovie);
      const { canonicalUrl, movieUrl } = buildShareMovieUrls({
        webOrigin: trustedOrigin,
        movieId: movie.id,
      });
      const html = renderMovieShareHtml({ movie, canonicalUrl, movieUrl });
      applyShareSecurityHeaders(res);
      return res.status(200).send(html);
    } catch (error) {
      if ((error instanceof CatalogHttpError || error?.isAppError) && error.status === 404) {
        applyShareSecurityHeaders(res);
        return res.status(404).send(
          renderShareErrorHtml({
            status: 404,
            title: 'Không tìm thấy phim',
            message: 'Phim không tồn tại hoặc chưa ở trạng thái công khai.',
          }),
        );
      }
      return next(error);
    }
  });

  return router;
}
