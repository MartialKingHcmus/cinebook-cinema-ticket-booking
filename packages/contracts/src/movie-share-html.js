const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function escapeHtml(value) {
  return value.replace(
    /[&<>"']/g,
    (char) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[char],
  );
}

function requiredText(value, maxLength) {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength) {
    throw new TypeError('Invalid public movie text');
  }
  return value;
}

function trustedUrl(value, pathname) {
  if (typeof value !== 'string') throw new TypeError('Invalid share URL');
  const url = new URL(value);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== pathname ||
    url.search ||
    url.hash
  ) {
    throw new TypeError('Invalid share URL');
  }
  return url;
}

// The HTTP owner supplies an already-authorized public Movie DTO and URLs from WEB_ORIGIN.
// This pure renderer performs no network, cookie, credential, or authorization work.
export function renderMovieShareHtml({ movie, canonicalUrl, movieUrl }) {
  if (!movie || typeof movie.id !== 'string' || !UUID.test(movie.id)) {
    throw new TypeError('Invalid public movie ID');
  }
  const title = requiredText(movie.title, 200);
  const synopsis = movie.synopsis == null ? '' : requiredText(movie.synopsis, 10000);
  if (
    !Number.isSafeInteger(movie.durationMinutes) ||
    movie.durationMinutes < 1 ||
    !Array.isArray(movie.genres) ||
    movie.genres.some((genre) => !genre || typeof genre.name !== 'string')
  ) {
    throw new TypeError('Invalid public movie data');
  }
  const canonical = trustedUrl(canonicalUrl, `/share/movies/${movie.id}`);
  const destination = trustedUrl(movieUrl, `/movies/${movie.id}`);
  if (canonical.origin !== destination.origin) throw new TypeError('Share origins must match');
  const genres = movie.genres.map((genre) => requiredText(genre.name, 200)).join(', ');
  const releaseDate = movie.releaseDate == null ? '' : requiredText(movie.releaseDate, 40);
  const description = synopsis ? [...synopsis].slice(0, 200).join('') : title;
  return [
    '<!doctype html>',
    '<html lang="vi">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(title)} | Cinebook</title>`,
    `<meta name="description" content="${escapeHtml(description)}">`,
    `<link rel="canonical" href="${escapeHtml(canonical.href)}">`,
    '<meta property="og:type" content="website">',
    `<meta property="og:title" content="${escapeHtml(title)}">`,
    `<meta property="og:description" content="${escapeHtml(description)}">`,
    `<meta property="og:url" content="${escapeHtml(canonical.href)}">`,
    '<meta property="og:locale" content="vi_VN">',
    '<meta property="og:site_name" content="Cinebook">',
    '</head>',
    '<body>',
    '<header><a href="/">Cinebook</a></header>',
    '<main>',
    `<h1>${escapeHtml(title)}</h1>`,
    `<p>${escapeHtml(synopsis)}</p>`,
    '<dl>',
    `<dt>Thời lượng</dt><dd>${movie.durationMinutes} phút</dd>`,
    `<dt>Thể loại</dt><dd>${escapeHtml(genres)}</dd>`,
    `<dt>Ngày phát hành</dt><dd>${escapeHtml(releaseDate)}</dd>`,
    '</dl>',
    `<a href="${escapeHtml(destination.href)}">Xem phim và lịch chiếu</a>`,
    '</main>',
    '</body>',
    '</html>',
    '',
  ].join('\n');
}
