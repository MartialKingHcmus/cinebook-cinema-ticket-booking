import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { ArrowLeft, Calendar, Clock, ExternalLink, Film } from 'lucide-react';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { Button } from '../../components/ui/button.jsx';
import { ShowtimesDiscoverySection } from '../showtimes/ShowtimesDiscoverySection.jsx';
import { MOVIE_STATUS_LABELS, fetchPublicMovie, movieQueryKeys } from './movies.api.js';

function isSafeHttpUrl(url) {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function formatReleaseDate(value) {
  if (!value) return null;
  const parts = String(value).split('-');
  if (parts.length !== 3) return value;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

export function MovieDetailPage({
  movieId: movieIdProp,
  onSelectShowtime,
  backTo = '/movies',
} = {}) {
  const params = useParams();
  const movieId = movieIdProp ?? params.movieId;
  const [imageError, setImageError] = useState(false);

  const movieQuery = useQuery({
    queryKey: movieQueryKeys.detail(movieId),
    queryFn: () => fetchPublicMovie(movieId),
    enabled: Boolean(movieId),
    staleTime: 60_000,
  });

  if (!movieId) {
    return (
      <EmptyState
        title="Không tìm thấy mã phim"
        description="Vui lòng chọn một bộ phim từ danh sách để xem chi tiết."
      />
    );
  }

  if (movieQuery.isPending) {
    return <LoadingState label="Đang tải thông tin chi tiết phim…" />;
  }

  if (movieQuery.isError) {
    return (
      <ErrorState
        message={movieQuery.error?.message || 'Không thể tải thông tin phim.'}
        onRetry={() => movieQuery.refetch()}
      />
    );
  }

  const movie = movieQuery.data?.data;
  if (!movie) {
    return (
      <EmptyState
        title="Không tìm thấy phim"
        description="Bộ phim này không tồn tại hoặc đã ngừng hiển thị."
      />
    );
  }

  const statusLabel = MOVIE_STATUS_LABELS[movie.status] ?? movie.status;
  const releaseLabel = formatReleaseDate(movie.releaseDate);
  const showPoster = Boolean(movie.posterUrl) && !imageError;
  const safeTrailerUrl = isSafeHttpUrl(movie.trailerUrl) ? movie.trailerUrl : null;

  return (
    <div className="space-y-8">
      <div>
        <Link
          to={backTo}
          className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-primary hover:underline"
        >
          <ArrowLeft aria-hidden="true" className="h-4 w-4" />
          Quay lại danh sách phim
        </Link>
      </div>

      <article className="grid grid-cols-1 gap-6 rounded-lg border border-border bg-surface p-4 sm:p-6 md:grid-cols-[240px_1fr]">
        <div className="mx-auto w-full max-w-[240px]">
          <div className="relative aspect-[2/3] w-full overflow-hidden rounded-lg border border-border bg-background">
            {showPoster ? (
              <img
                src={movie.posterUrl}
                alt={`Poster phim ${movie.title}`}
                width={240}
                height={360}
                loading="lazy"
                onError={() => setImageError(true)}
                className="h-full w-full object-cover"
              />
            ) : (
              <div
                aria-label={`Poster chữ thay thế cho phim ${movie.title}`}
                className="flex h-full w-full flex-col items-center justify-center gap-2 p-4 text-center text-muted"
              >
                <Film aria-hidden="true" className="h-10 w-10" />
                <span className="text-sm font-semibold text-foreground">{movie.title}</span>
              </div>
            )}
          </div>
        </div>

        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="rounded border border-border bg-background px-2.5 py-1 font-semibold text-primary">
              {statusLabel}
            </span>
            {movie.ageRating && (
              <span className="rounded border border-border bg-background px-2.5 py-1 font-semibold text-foreground">
                {movie.ageRating}
              </span>
            )}
            <span className="inline-flex items-center gap-1 text-muted">
              <Clock aria-hidden="true" className="h-3.5 w-3.5" />
              {movie.durationMinutes} phút
            </span>
            {releaseLabel && (
              <span className="inline-flex items-center gap-1 text-muted">
                <Calendar aria-hidden="true" className="h-3.5 w-3.5" />
                Khởi chiếu: {releaseLabel}
              </span>
            )}
          </div>

          <h1 className="text-2xl font-bold text-foreground sm:text-3xl">{movie.title}</h1>

          {Array.isArray(movie.genres) && movie.genres.length > 0 && (
            <ul aria-label="Thể loại phim" className="flex flex-wrap gap-2">
              {movie.genres.map((genre) => (
                <li
                  key={genre.id}
                  className="rounded-md border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground"
                >
                  {genre.name}
                </li>
              ))}
            </ul>
          )}

          {movie.synopsis && (
            <p className="whitespace-pre-line text-sm leading-relaxed text-foreground">
              {movie.synopsis}
            </p>
          )}

          <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
            {movie.director && (
              <div>
                <dt className="font-semibold text-muted">Đạo diễn</dt>
                <dd className="text-foreground">{movie.director}</dd>
              </div>
            )}
            {Array.isArray(movie.castNames) && movie.castNames.length > 0 && (
              <div>
                <dt className="font-semibold text-muted">Diễn viên</dt>
                <dd className="text-foreground">{movie.castNames.join(', ')}</dd>
              </div>
            )}
          </dl>

          {safeTrailerUrl && (
            <div className="pt-2">
              <Button asChild variant="outline" className="min-h-11 gap-2">
                <a href={safeTrailerUrl} target="_blank" rel="noopener noreferrer">
                  Xem trailer
                  <ExternalLink aria-hidden="true" className="h-4 w-4" />
                </a>
              </Button>
            </div>
          )}
        </div>
      </article>

      <ShowtimesDiscoverySection
        movieId={movie.id}
        onSelectShowtime={onSelectShowtime}
        heading="Lịch chiếu phim này"
      />
    </div>
  );
}
