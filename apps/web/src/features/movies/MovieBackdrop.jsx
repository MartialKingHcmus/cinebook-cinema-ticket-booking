import { useState } from 'react';
import { movieBackdrop } from './movie-presentation.js';

export function MovieBackdrop({ movie, className = '' }) {
  const backdrop = movieBackdrop(movie);
  const [failed, setFailed] = useState([]);
  const src = [backdrop, movie.posterUrl].find((url) => url && !failed.includes(url));
  if (!src) return null;

  return (
    <img
      className={className}
      data-ambient={src !== backdrop || undefined}
      src={src}
      alt=""
      width={1600}
      height={840}
      onError={() => setFailed((previous) => [...previous, src])}
    />
  );
}
