import referenceCatalogue from '../../routes/movie-artwork.json';
const unpublished = new Set(
  referenceCatalogue.filter((movie) => movie.unpublishedDuration).map((movie) => movie.id),
);
export function displayMovieDuration(movie) {
  if (!movie.durationMinutes || (movie.durationMinutes === 1 && unpublished.has(movie.id)))
    return 'Chưa công bố';
  return movie.durationMinutes >= 60
    ? Math.floor(movie.durationMinutes / 60) + ' giờ ' + (movie.durationMinutes % 60) + ' phút'
    : movie.durationMinutes + ' phút';
}

export function movieBackdrop(movie) {
  return (
    movie?.backdropUrl ||
    referenceCatalogue.find((item) => item.id === movie?.id)?.backdropUrl ||
    (movie?.posterUrl &&
      referenceCatalogue.find((item) => item.posterUrl === movie.posterUrl)?.backdropUrl) ||
    null
  );
}
