import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { ArrowLeft, Calendar, Clock, ExternalLink, Film } from 'lucide-react';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { Button } from '../../components/ui/button.jsx';
import { Badge, Card } from '../../components/ui/feedback.jsx';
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

function isSafePosterUrl(url) {
  if (!url || typeof url !== 'string') return false;
  if (/^\/images\/posters\/[a-z0-9][a-z0-9_-]*\.(?:svg|png|jpe?g|webp)$/i.test(url)) {
    return true;
  }
  return isSafeHttpUrl(url);
}

export function MovieDetailPage({
  movieId: movieIdProp,
  onSelectShowtime,
  backTo = '/movies',
} = {}) {
  const params = useParams();
  const movieId = movieIdProp ?? params.movieId;
  const [failedPosterUrl, setFailedPosterUrl] = useState(null);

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
  const showPoster = isSafePosterUrl(movie.posterUrl) && failedPosterUrl !== movie.posterUrl;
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

      <article>
        <Card className="grid grid-cols-1 gap-6 sm:p-6 md:grid-cols-[240px_1fr]">
          <div className="mx-auto w-full max-w-[240px]">
            <div className="relative aspect-[2/3] w-full overflow-hidden rounded-control border border-border bg-background">
              {showPoster ? (
                <img
                  src={movie.posterUrl}
                  alt={`Poster phim ${movie.title}`}
                  width={240}
                  height={360}
                  loading="lazy"
                  onError={() => setFailedPosterUrl(movie.posterUrl)}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div
                  aria-label={`Poster chữ thay thế cho phim ${movie.title}`}
                  className="flex h-full w-full flex-col items-center justify-center gap-2 p-4 text-center text-muted-foreground"
                >
                  <Film aria-hidden="true" className="h-10 w-10" />
                  <span className="film-title text-base text-foreground">{movie.title}</span>
                </div>
              )}
            </div>
          </div>

          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2 text-metadata">
              <Badge>{statusLabel}</Badge>
              {movie.ageRating && (
                <Badge className="border border-border bg-background text-foreground">
                  {movie.ageRating}
                </Badge>
              )}
              <span className="inline-flex items-center gap-1 text-muted-foreground">
                <Clock aria-hidden="true" className="h-3.5 w-3.5" />
                {movie.durationMinutes} phút
              </span>
              {releaseLabel && (
                <span className="inline-flex items-center gap-1 text-muted-foreground">
                  <Calendar aria-hidden="true" className="h-3.5 w-3.5" />
                  Khởi chiếu: {releaseLabel}
                </span>
              )}
            </div>

            <h1 className="film-title text-heading-lg text-foreground sm:text-heading-xl">
              {movie.title}
            </h1>

            {Array.isArray(movie.genres) && movie.genres.length > 0 && (
              <ul aria-label="Thể loại phim" className="flex flex-wrap gap-2">
                {movie.genres.map((genre) => (
                  <li key={genre.id}>
                    <Badge className="border border-border bg-background text-foreground">
                      {genre.name}
                    </Badge>
                  </li>
                ))}
              </ul>
            )}

            {movie.synopsis && (
              <p className="whitespace-pre-line text-small leading-relaxed text-foreground">
                {movie.synopsis}
              </p>
            )}

            <dl className="grid grid-cols-1 gap-2 text-small sm:grid-cols-2">
              {movie.director && (
                <div>
                  <dt className="font-semibold text-muted-foreground">Đạo diễn</dt>
                  <dd className="text-foreground">{movie.director}</dd>
                </div>
              )}
              {Array.isArray(movie.castNames) && movie.castNames.length > 0 && (
                <div>
                  <dt className="font-semibold text-muted-foreground">Diễn viên</dt>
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
        </Card>
      </article>

      <ShowtimesDiscoverySection
        movieId={movie.id}
        onSelectShowtime={onSelectShowtime}
        heading="Lịch chiếu phim này"
      />
    </div>
  );
}
