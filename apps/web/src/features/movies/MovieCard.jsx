import { tmdbPosterSrcSet } from './movie-poster.js';
import { formatVietnamDate } from '../../lib/format.js';
import { MovieStatusBadge } from './MovieStatusBadge.jsx';
import { useState } from 'react';
import { displayMovieDuration } from './movie-presentation.js';
import { Link } from 'react-router';
import { Film, Ticket, CalendarDays } from 'lucide-react';

export function MovieCard({ movie, onSelectMovie, to, showStatus = false }) {
  const [failedPosterUrl, setFailedPosterUrl] = useState(null);
  const soon = movie.status === 'coming_soon';
  const showPoster = Boolean(movie.posterUrl) && failedPosterUrl !== movie.posterUrl;
  const content = (
    <>
      <div className="cine-poster relative aspect-[2/3] w-full overflow-hidden rounded-small bg-surface">
        {showPoster ? (
          <img
            src={movie.posterUrl}
            srcSet={tmdbPosterSrcSet(movie.posterUrl)}
            sizes="(max-width: 767px) 45vw, 300px"
            alt={'Poster phim ' + movie.title}
            width={320}
            height={480}
            loading="lazy"
            onError={() => setFailedPosterUrl(movie.posterUrl)}
            draggable={false}
            className="cine-poster-img h-full w-full object-cover"
          />
        ) : (
          <div
            aria-label={'Poster chữ thay thế cho phim ' + movie.title}
            className="flex h-full w-full flex-col items-center justify-center gap-2 p-4 text-center text-muted-foreground"
          >
            <Film aria-hidden="true" size={32} />
            <span className="film-title line-clamp-3 text-base text-foreground">{movie.title}</span>
          </div>
        )}
        <span className="poster-veil" aria-hidden="true">
          <span>
            {soon ? <CalendarDays size={18} /> : <Ticket size={18} />}{' '}
            {soon ? 'Chi tiết' : 'Đặt vé'}
          </span>
        </span>
      </div>
      <h3 title={movie.title} className="cine-tile-title">
        {movie.title}
      </h3>
      <div className="cine-tile-meta">
        {movie.ageRating && <span className="cine-age">{movie.ageRating}</span>}
        {showStatus && <MovieStatusBadge status={movie.status} />}
        <span>
          {soon
            ? movie.releaseDate
              ? 'Khởi chiếu ' + formatVietnamDate(movie.releaseDate)
              : 'Khởi chiếu chưa công bố'
            : displayMovieDuration(movie)}
        </span>
      </div>
      {movie.genres?.length > 0 && (
        <p className="cine-tile-genres" title={movie.genres.map((g) => g.name).join(', ')}>
          {movie.genres.map((g) => g.name).join(', ')}
        </p>
      )}
    </>
  );
  const classes =
    'cine-poster-link group block w-full rounded-small text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus';
  return (
    <article className="h-full">
      {onSelectMovie ? (
        <button type="button" onClick={() => onSelectMovie(movie)} className={classes}>
          {content}
        </button>
      ) : (
        <Link to={to ?? '/movies/' + movie.id} className={classes}>
          {content}
        </Link>
      )}
    </article>
  );
}
