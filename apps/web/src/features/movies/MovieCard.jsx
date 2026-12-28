import { useState } from 'react';
import { Link } from 'react-router';
import { Clock, Film } from 'lucide-react';
import { Badge } from '../../components/ui/feedback.jsx';
import { MOVIE_STATUS_LABELS } from './movies.api.js';

function formatReleaseDate(value) {
  if (!value) return null;
  const parts = String(value).split('-');
  if (parts.length !== 3) return value;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

export function MovieCard({ movie, onSelectMovie, to }) {
  const [failedPosterUrl, setFailedPosterUrl] = useState(null);
  const destination = to ?? `/movies/${movie.id}`;
  const statusLabel = MOVIE_STATUS_LABELS[movie.status] ?? movie.status;
  const releaseLabel = formatReleaseDate(movie.releaseDate);
  const showPoster = Boolean(movie.posterUrl) && failedPosterUrl !== movie.posterUrl;

  const content = (
    <>
      <div className="relative aspect-[2/3] w-full overflow-hidden rounded-t-control border-b border-border bg-background">
        {showPoster ? (
          <img
            src={movie.posterUrl}
            alt={`Poster phim ${movie.title}`}
            width={320}
            height={480}
            loading="lazy"
            onError={() => setFailedPosterUrl(movie.posterUrl)}
            className="h-full w-full object-cover"
          />
        ) : (
          <div
            aria-label={`Poster chữ thay thế cho phim ${movie.title}`}
            className="flex h-full w-full flex-col items-center justify-center gap-2 p-4 text-center text-muted-foreground"
          >
            <Film aria-hidden="true" className="h-8 w-8" />
            <span className="film-title line-clamp-3 text-base text-foreground">{movie.title}</span>
          </div>
        )}
        {movie.ageRating && (
          <Badge className="absolute left-2 top-2 border border-border bg-surface text-foreground">
            {movie.ageRating}
          </Badge>
        )}
      </div>

      <div className="flex flex-1 flex-col gap-2 p-4">
        <div className="flex items-center justify-between gap-2 text-metadata">
          <Badge>{statusLabel}</Badge>
          <span className="inline-flex items-center gap-1 text-muted-foreground">
            <Clock aria-hidden="true" className="h-3.5 w-3.5" />
            {movie.durationMinutes} phút
          </span>
        </div>

        <h3 className="film-title line-clamp-2 text-heading-sm text-foreground">{movie.title}</h3>

        {Array.isArray(movie.genres) && movie.genres.length > 0 && (
          <p className="line-clamp-1 text-metadata text-muted-foreground">
            {movie.genres.map((genre) => genre.name).join(' · ')}
          </p>
        )}

        {releaseLabel && (
          <p className="mt-auto text-metadata text-muted-foreground">Khởi chiếu: {releaseLabel}</p>
        )}
      </div>
    </>
  );

  const cardClasses =
    'group flex h-full flex-col rounded-control border border-border bg-surface text-left transition-colors hover:border-primary hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus';

  if (onSelectMovie) {
    return (
      <article className="h-full">
        <button
          type="button"
          onClick={() => onSelectMovie(movie)}
          className={`${cardClasses} w-full`}
        >
          {content}
        </button>
      </article>
    );
  }

  return (
    <article className="h-full">
      <Link to={destination} className={cardClasses}>
        {content}
      </Link>
    </article>
  );
}
