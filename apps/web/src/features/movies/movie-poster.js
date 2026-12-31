export function tmdbPosterSrcSet(src) {
  const match = /^https:\/\/image\.tmdb\.org\/t\/p\/(?:original|w\d+)\/(.+)$/i.exec(src ?? '');
  if (!match) return undefined;

  return [342, 500, 780]
    .map((width) => `https://image.tmdb.org/t/p/w${width}/${match[1]} ${width}w`)
    .join(', ');
}
