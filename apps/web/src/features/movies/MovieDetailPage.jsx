import { useState } from 'react';
import { displayMovieDuration } from './movie-presentation.js';
import referenceCatalogue from '../../routes/reference-catalogue.json';
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { ArrowLeft, Calendar, Clock, ExternalLink, Film } from 'lucide-react';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { Button } from '../../components/ui/button.jsx';
import { Badge } from '../../components/ui/feedback.jsx';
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
  const demoArt = import.meta.env.VITE_MEDICINE_DEMO_CATALOGUE === 'true' ? referenceCatalogue.find(item => item.id === movie.id) : null;
  const backdrop = movie.backdropUrl || demoArt?.backdropUrl;
  const ambient = backdrop || movie.posterUrl;
  const safeTrailerUrl = isSafeHttpUrl(movie.trailerUrl) ? movie.trailerUrl : null;

  return (
    <div className="cine-detail-page space-y-8">
      <div>
        <Link
          to={backTo}
          className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-primary hover:underline"
        >
          <ArrowLeft aria-hidden="true" className="h-4 w-4" />
          Quay lại danh sách phim
        </Link>
      </div>

      <article className="cine-detail-intro">
        {ambient && <div className={`cine-detail-backdrop ${backdrop ? "" : "cine-detail-ambient"}`} aria-hidden="true"><img src={ambient} alt="" width={1600} height={840}/><div/></div>}
        <div className="cine-detail-card grid grid-cols-[7.5rem_minmax(0,1fr)] gap-x-4 gap-y-5 md:grid-cols-[13rem_minmax(0,1fr)] md:grid-rows-[auto_1fr] md:gap-x-10 lg:grid-cols-[18rem_minmax(0,1fr)] lg:gap-x-12">
          <div className="w-full self-start md:row-span-2">
            <div className="relative aspect-[2/3] w-full overflow-hidden rounded-control border border-border bg-background">
              {showPoster ? (
                <img
                  src={movie.posterUrl}
                  alt={`Poster phim ${movie.title}`}
                  width={240}
                  height={360}
                  loading="eager"
                  onError={() => setImageError(true)}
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

          <h1 className="display-wide min-w-0 self-center text-2xl font-extrabold sm:text-4xl md:self-start lg:text-5xl">{movie.title}</h1>
          <div className="col-span-2 min-w-0 space-y-4 md:col-span-1">
            <div className="cine-detail-facts flex flex-wrap items-center gap-2.5 text-metadata">
              <Badge>{statusLabel}</Badge>
              {movie.ageRating && (
                <Badge className="border border-border bg-background text-foreground">
                  {movie.ageRating}
                </Badge>
              )}
              <span className="inline-flex items-center gap-1 text-muted-foreground">
                <Clock aria-hidden="true" className="h-3.5 w-3.5" />
                {displayMovieDuration(movie)}
              </span>
              {releaseLabel && (
                <span className="inline-flex items-center gap-1 text-muted-foreground">
                  <Calendar aria-hidden="true" className="h-3.5 w-3.5" />
                  Khởi chiếu: {releaseLabel}
                </span>
              )}
            </div>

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
              <p className="max-w-prose whitespace-pre-line leading-relaxed text-foreground">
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
