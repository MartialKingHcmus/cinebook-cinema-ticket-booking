// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { renderMovieShareHtml } from '../../../../packages/contracts/src/movie-share-html.js';

const id = '10000000-0000-4000-8000-000000000001';
const input = {
  movie: {
    id,
    title: 'Phim Việt',
    synopsis: 'Nội dung',
    durationMinutes: 120,
    releaseDate: null,
    genres: [{ id, name: 'Hành động' }],
  },
  canonicalUrl: `http://localhost:5173/share/movies/${id}`,
  movieUrl: `http://localhost:5173/movies/${id}`,
};
const parse = (html) => new DOMParser().parseFromString(html, 'text/html');

it('renders initial HTML and metadata without a script or extra DTO fields', () => {
  const html = renderMovieShareHtml({
    ...input,
    movie: { ...input.movie, internal: 'private-value' },
  });
  const document = parse(html);
  expect(document.querySelector('h1').textContent).toBe('Phim Việt');
  expect(document.querySelector('link[rel=canonical]').href).toBe(input.canonicalUrl);
  expect(document.querySelector('meta[property="og:title"]').content).toBe('Phim Việt');
  expect(document.querySelector('a[href*="/movies/"]').href).toBe(input.movieUrl);
  expect(document.querySelectorAll('script, iframe, img')).toHaveLength(0);
  expect(html).not.toContain('private-value');
  expect(renderMovieShareHtml(input)).toBe(renderMovieShareHtml(input));
});

it('escapes text and metadata attributes', () => {
  const payload = `"><script>alert('x')</script>&`;
  const document = parse(
    renderMovieShareHtml({
      ...input,
      movie: {
        ...input.movie,
        title: payload,
        synopsis: payload,
        releaseDate: payload,
        genres: [{ name: payload }],
      },
    }),
  );
  expect(document.querySelector('h1').textContent).toBe(payload);
  expect(document.querySelector('meta[name=description]').content).toBe(payload);
  expect(document.querySelectorAll('script, [onerror], [onload]')).toHaveLength(0);
});

it.each([
  'javascript:alert(1)',
  `https://user:secret@example.test/share/movies/${id}`,
  `http://localhost:5173/share/movies/${id}?token=x`,
  `http://localhost:5173/share/movies/${id}#fragment`,
])('rejects unsafe canonical URL %s', (canonicalUrl) => {
  expect(() => renderMovieShareHtml({ ...input, canonicalUrl })).toThrow();
});

it('rejects mismatched origins and movie identities', () => {
  expect(() =>
    renderMovieShareHtml({ ...input, movieUrl: `https://other.test/movies/${id}` }),
  ).toThrow();
  expect(() =>
    renderMovieShareHtml({ ...input, movie: { ...input.movie, id: '../other' } }),
  ).toThrow();
});

it('does not invent optional synopsis or release date values', () => {
  const document = parse(
    renderMovieShareHtml({
      ...input,
      movie: {
        ...input.movie,
        synopsis: null,
        releaseDate: null,
        genres: [],
      },
    }),
  );
  expect(document.querySelector('meta[name=description]').content).toBe(input.movie.title);
  expect(document.querySelector('h1').textContent).toBe(input.movie.title);
});

it.each([
  'javascript:alert(1)',
  input.movieUrl + '?email=private',
  input.movieUrl + '#bad',
  input.canonicalUrl,
])('rejects unsafe movie link %s', (movieUrl) => {
  expect(() => renderMovieShareHtml({ ...input, movieUrl })).toThrow();
});
