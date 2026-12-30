import { tmdbPosterSrcSet } from '../features/movies/movie-poster.js';
import { formatVietnamClock, formatVietnamDate } from '../lib/format.js';
import { CinemaSectionDivider } from '../components/cinema-section-divider.jsx';
import { memo, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, ChevronLeft, ChevronRight, Film, Pause, Play, Ticket } from 'lucide-react';
import { Link } from 'react-router';
import { Button } from '../components/ui/button.jsx';
import { ErrorState, LoadingState } from '../components/async-state.jsx';
import { homeMoviesQuery, isCompactHomeViewport } from './home-queries.js';
import { MovieCard } from '../features/movies/MovieCard.jsx';
import { displayMovieDuration } from '../features/movies/movie-presentation.js';
import { MovieBackdrop } from '../features/movies/MovieBackdrop.jsx';
import { fetchPublicShowtimes, getVietnamDateKey } from '../features/showtimes/showtimes.api.js';
import { SeasonalHero } from './tet.jsx';
import { ReferenceServices, RankedMovies, TicketDivider } from './medicine-home-details.jsx';
import { isCinemaSeason } from '../app/cinema-season.js';

const REFERENCE_HERO = [
  '31c8deca-29ad-5c51-906b-bffb1bc1e481',
  '71d3b380-7370-53e3-9d3a-2d66c01e5904',
  'd380ff95-8bb2-5cf8-bf1f-2a3ab4d8b62e',
];
const TILTS = [-2.2, 1.4, -0.8, 2.4, 1.7, -1.6, 2.1, -1.2];
const dayOptions = { weekday: 'short', day: '2-digit', month: '2-digit' };

function PosterPicture({ movie, className = '', eager = false }) {
  const [failed, setFailed] = useState(false);
  return movie.posterUrl && !failed ? (
    <img
      className={className}
      src={movie.posterUrl}
      srcSet={tmdbPosterSrcSet(movie.posterUrl)}
      sizes="(max-width: 767px) 45vw, 300px"
      alt={movie.title}
      loading={eager ? 'eager' : 'lazy'}
      onError={() => setFailed(true)}
      width={240}
      height={360}
    />
  ) : (
    <span className={'cine-poster-fallback ' + className}>
      <Film aria-hidden="true" />
      {movie.title}
    </span>
  );
}

function WordTitle({ text }) {
  return (
    <h1 className="cine-film-title display-wide">
      {text.split(' ').map((word, i) => (
        <span key={i}>
          {i > 0 ? ' ' : ''}
          <span className="hero-word hero-word-in">
            <span style={{ '--i': i }}>{word}</span>
          </span>
        </span>
      ))}
    </h1>
  );
}

function Featured({ movies, showtimes, stopped, setStopped }) {
  const [index, setIndex] = useState(0);
  const [engaged, setEngaged] = useState(false);
  const nowKey = getVietnamDateKey(Date.now());
  const month = Number(nowKey.slice(5, 7));
  const season = isCinemaSeason();
  const scheduled = showtimes.filter((s) => new Date(s.startAt).getTime() > Date.now());
  const nearest = scheduled[0] && getVietnamDateKey(scheduled[0].startAt);
  const sameDay = scheduled.filter((s) => getVietnamDateKey(s.startAt) === nearest);
  const showing = movies.filter((m) => sameDay.some((s) => s.movieId === m.id));
  const pool = showing.length ? showing : movies;
  const selected = REFERENCE_HERO.flatMap((id) => pool.find((m) => m.id === id) ?? []);
  const films = [...selected, ...pool.filter((m) => !selected.includes(m))]
    .slice(0, 4)
    .map((movie) => ({ kind: 'film', id: movie.id, movie }));
  const thisMonth = [...movies]
    .sort(
      (a, b) =>
        (b.releaseDate || '').localeCompare(a.releaseDate || '') ||
        a.title.localeCompare(b.title, 'vi'),
    )
    .filter((m) => m.releaseDate?.startsWith(nowKey.slice(0, 7)) && m.posterUrl)
    .slice(0, 8);
  const hot =
    season && thisMonth.length >= 4
      ? [
          {
            kind: 'hot',
            id: 'monthly',
            month,
            movies: thisMonth,
            total: movies.filter((m) => m.releaseDate?.startsWith(nowKey.slice(0, 7))).length,
          },
        ]
      : [];
  const slides = [...hot, ...films];
  const slide = slides[index % Math.max(slides.length, 1)];
  const movie = slide?.movie;

  const times = movie ? sameDay.filter((s) => s.movieId === movie.id) : [];
  useEffect(() => {
    if (
      stopped ||
      engaged ||
      slides.length < 2 ||
      window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
    )
      return;
    const timer = window.setInterval(() => setIndex((i) => (i + 1) % slides.length), 7000);
    return () => window.clearInterval(timer);
  }, [stopped, engaged, slides.length]);
  const show = (i) => setIndex((i + slides.length) % slides.length);
  if (!slide)
    return (
      <section className="cine-hero cine-hero-empty">
        <div className="content-container cine-hero-copy">
          <Film size={48} aria-hidden="true" />
          <h1>Điện ảnh, ngay trong tầm tay</h1>
          <p>Khám phá các bộ phim và chọn suất chiếu phù hợp tại rạp.</p>
          <Button asChild>
            <Link to="/movies">
              Khám phá phim <ArrowRight size={18} />
            </Link>
          </Button>
        </div>
      </section>
    );
  return (
    <section
      className={
        'cine-hero cine-source-hero ' +
        (season ? 'cine-season-hero' : '') +
        (slide.kind === 'hot' ? ' cine-hero-hot' : '')
      }
      aria-label="Phim nổi bật"
      aria-roledescription="carousel"
      data-stopped={stopped || undefined}
      onMouseEnter={() => setEngaged(true)}
      onMouseLeave={() => setEngaged(false)}
      onFocus={() => setEngaged(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setEngaged(false);
      }}
    >
      <div className="hero-stage cine-stage" aria-hidden="true">
        <div key={slide.id} className="cine-stage-layer hero-wipe">
          {movie ? (
            <MovieBackdrop movie={movie} className="cine-hero-backdrop hero-settle" />
          ) : (
            <picture>
              <source media="(width < 768px)" srcSet="/tet-town-mobile.webp" />
              <img
                className="cine-hero-backdrop"
                src="/tet-town.webp"
                alt=""
                width={1920}
                height={640}
                fetchPriority="high"
              />
            </picture>
          )}
          <div className={'cine-source-shade ' + (movie ? 'hero-shade' : 'hero-shade-hot')} />
        </div>
      </div>
      {season && <SeasonalHero stopped={stopped} />}
      <div className="content-container cine-hero-zone hero-zone">
        <div key={slide.id} className="cine-hero-panel">
          {slide.kind === 'hot' ? (
            <div className="cine-hot-grid">
              <div className="cine-hot-intro">
                <h1 className="display-wide">
                  <span className="neon">Phim hot</span>
                  <span className="neon">tháng {slide.month}</span>
                </h1>
                <p className="cine-enter">
                  {slide.total} phim đang chiếu ra mắt trong tháng này. Chọn một áp phích để xem
                  lịch và đặt vé.
                </p>
                <Button className="sweep cine-enter" asChild>
                  <Link to="/movies?status=now_showing">
                    <Ticket size={19} /> Chọn phim
                  </Link>
                </Button>
              </div>
              <ul className="cine-stamp-grid">
                {slide.movies.map((item, i) => (
                  <li key={item.id}>
                    <Link
                      className="stamp cine-stamp"
                      to={'/movies/' + item.id}
                      style={{ '--r': TILTS[i] + 'deg', '--i': i }}
                      aria-label={item.title}
                    >
                      <PosterPicture movie={item} eager />
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <div className="cine-film-copy">
              <p className="cine-feature-label cine-enter">
                {nearest === nowKey || !nearest ? (
                  <>
                    <Film size={18} /> Đang chiếu
                  </>
                ) : (
                  <>
                    Suất gần nhất ·{' '}
                    <strong>
                      {formatVietnamDate(times[0]?.startAt || scheduled[0]?.startAt, dayOptions)}
                    </strong>
                  </>
                )}
              </p>
              <WordTitle text={movie.title} />
              <div className="cine-hero-meta cine-enter">
                {movie.ageRating && <span className="cine-age">{movie.ageRating}</span>}
                {movie.durationMinutes && <span>{displayMovieDuration(movie)}</span>}
                {movie.genres?.length > 0 && (
                  <span>{movie.genres.map((g) => g.name).join(', ')}</span>
                )}
                {movie.releaseDate && (
                  <span>Khởi chiếu {formatVietnamDate(movie.releaseDate)}</span>
                )}
              </div>
              {movie.synopsis && (
                <p className="cine-hero-description cine-enter">{movie.synopsis}</p>
              )}
              {times.length > 0 && (
                <div className="cine-showtime-zone cine-enter">
                  <div className="flex items-baseline gap-3">
                    <h2>
                      Suất chiếu{' '}
                      {nearest === nowKey
                        ? 'hôm nay'
                        : formatVietnamDate(times[0].startAt, dayOptions)}
                    </h2>
                    <small>{times.length} suất</small>
                  </div>
                  <ul>
                    {times.slice(0, 5).map((s) => (
                      <li key={s.id}>
                        <Link to={'/showtimes/' + s.id + '/seats'} className="cine-hero-showtime">
                          <strong>{formatVietnamClock(s.startAt)}</strong>
                          <span>{s.format}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <Button className="sweep cine-enter" asChild>
                <Link to={'/movies/' + movie.id}>
                  <Ticket size={19} /> Đặt vé
                </Link>
              </Button>
            </div>
          )}
        </div>
        {slides.length > 1 && (
          <div className="cine-source-pickers" aria-label="Chọn phim hoặc mục nổi bật">
            <ul
              onKeyDown={(e) => {
                if (['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(e.key)) {
                  e.preventDefault();
                  const next =
                    (index +
                      (['ArrowRight', 'ArrowDown'].includes(e.key) ? 1 : -1) +
                      slides.length) %
                    slides.length;
                  show(next);
                  e.currentTarget.querySelectorAll('button')[next]?.focus();
                }
              }}
            >
              {slides.map((item, i) => (
                <li key={item.id}>
                  <button
                    title={item.kind === 'hot' ? 'Phim hot tháng ' + item.month : item.movie.title}
                    aria-label={
                      item.kind === 'hot' ? 'Phim hot tháng ' + item.month : item.movie.title
                    }
                    aria-current={item.id === slide.id || undefined}
                    onClick={() => show(i)}
                  >
                    {item.kind === 'hot' ? (
                      <span className="cine-hot-thumb">{item.month}</span>
                    ) : (
                      <PosterPicture movie={item.movie} eager />
                    )}
                    {item.id === slide.id && (
                      <span
                        key={slide.id + '-progress'}
                        className="hero-clock"
                        style={{ animationPlayState: engaged || stopped ? 'paused' : 'running' }}
                      />
                    )}
                  </button>
                </li>
              ))}
            </ul>
            <button
              className="cine-motion-stop"
              type="button"
              aria-label={stopped ? 'Tiếp tục tự chuyển' : 'Dừng tự chuyển'}
              aria-pressed={stopped}
              onClick={() => setStopped((v) => !v)}
            >
              {stopped ? <Play size={18} /> : <Pause size={18} />}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

const MovieRail = memo(function MovieRail({
  id,
  title,
  status,
  result,
  pending,
  error,
  refetch,
  drift,
}) {
  const list = useRef(null),
    drag = useRef(null),
    moved = useRef(false),
    engaged = useRef(false);
  const [edges, setEdges] = useState({ start: true, end: false });
  const data = result?.data;
  const movies = useMemo(
    () =>
      [...(data ?? [])].sort(
        (a, b) =>
          (status === 'coming_soon' ? 1 : -1) *
            (a.releaseDate || '').localeCompare(b.releaseDate || '') ||
          a.title.localeCompare(b.title, 'vi'),
      ),
    [data, status],
  );
  useEffect(() => {
    const el = list.current;
    if (!el) return;
    let frame = 0;
    function scheduleMeasure() {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const start = el.scrollLeft <= 1;
        const end = el.scrollLeft + el.clientWidth >= el.scrollWidth - 1;
        setEdges((previous) =>
          previous.start === start && previous.end === end ? previous : { start, end },
        );
      });
    }
    scheduleMeasure();
    el.addEventListener('scroll', scheduleMeasure, { passive: true });
    const obs = typeof ResizeObserver === 'function' ? new ResizeObserver(scheduleMeasure) : null;
    obs?.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener('scroll', scheduleMeasure);
      obs?.disconnect();
    };
  }, [movies.length]);
  useEffect(() => {
    if (!drift || window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) return;
    const timer = window.setInterval(() => {
      const el = list.current;
      if (!el || engaged.current) return;
      const bounds = el.getBoundingClientRect();
      if (bounds.top > innerHeight || bounds.bottom < 0) return;
      const item = el.querySelector('li');
      if (item)
        el.scrollBy({
          left:
            el.scrollLeft + el.clientWidth >= el.scrollWidth - 2
              ? -el.scrollLeft
              : item.offsetWidth + 24,
          behavior: 'smooth',
        });
    }, 6500);
    return () => window.clearInterval(timer);
  }, [drift]);
  const scroll = (direction) =>
    list.current?.scrollBy({
      left: direction * list.current.clientWidth,
      behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
        ? 'auto'
        : 'smooth',
    });
  return (
    <section
      className={'cine-rail band ' + (status === 'now_showing' ? 'band-teal' : 'band-nebula')}
      aria-labelledby={id}
    >
      <CinemaSectionDivider id={id} title={title}>
        <Link to={'/movies?status=' + status}>
          Xem tất cả {result?.meta?.totalItems || movies.length} phim
        </Link>
      </CinemaSectionDivider>
      <div className="cinema-rail-frame">
        <div className="cine-rail-controls">
          <button
            type="button"
            onClick={() => scroll(-1)}
            disabled={edges.start}
            aria-label={'Xem các phim trước: ' + title}
          >
            <ChevronLeft size={22} />
          </button>
          <button
            type="button"
            onClick={() => scroll(1)}
            disabled={edges.end}
            aria-label={'Xem các phim sau: ' + title}
          >
            <ChevronRight size={22} />
          </button>
        </div>
        {pending ? (
          <LoadingState label="Đang tải phim..." />
        ) : error ? (
          <ErrorState message="Không thể tải danh sách phim." onRetry={() => refetch()} />
        ) : movies.length ? (
          <ul
            ref={list}
            className="cine-rail-list"
            onPointerEnter={() => {
              engaged.current = true;
            }}
            onPointerLeave={() => {
              engaged.current = false;
              drag.current = null;
            }}
            onFocus={() => {
              engaged.current = true;
            }}
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget)) engaged.current = false;
            }}
            onPointerDown={(e) => {
              if (e.pointerType === 'mouse') {
                moved.current = false;
                drag.current = { x: e.clientX, scroll: e.currentTarget.scrollLeft };
              }
            }}
            onPointerMove={(e) => {
              if (!drag.current || !(e.buttons & 1)) return;
              const delta = e.clientX - drag.current.x;
              if (Math.abs(delta) > 6) {
                moved.current = true;
                e.currentTarget.scrollLeft = drag.current.scroll - delta;
              }
            }}
            onPointerUp={() => {
              drag.current = null;
            }}
            onClickCapture={(e) => {
              if (moved.current) {
                e.preventDefault();
                e.stopPropagation();
                moved.current = false;
              }
            }}
          >
            {movies.map((movie) => (
              <li key={movie.id}>
                <MovieCard movie={movie} />
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground py-5">Hiện chưa có phim trong danh mục này.</p>
        )}
      </div>
    </section>
  );
});

export function HomePage() {
  const showing = useQuery(homeMoviesQuery('now_showing'));
  const soon = useQuery(homeMoviesQuery('coming_soon'));
  const [compact] = useState(isCompactHomeViewport);
  // On mobile the rails are below the fold, so the hero gets the first paint.
  const deferredShowing = useDeferredValue(compact ? showing.data : null, null);
  const deferredSoon = useDeferredValue(compact ? soon.data : null, null);
  const showingRail = compact ? deferredShowing : showing.data;
  const soonRail = compact ? deferredSoon : soon.data;
  const schedule = useQuery({
    queryKey: ['cine-home', 'showtimes'],
    queryFn: () => fetchPublicShowtimes({ page: 1, pageSize: 50 }),
    staleTime: 30_000,
  });
  const [stopped, setStopped] = useState(false);
  return (
    <div className="cine-home">
      {showing.isPending ? (
        <section className="cine-hero cine-hero-empty cine-hero-loading">
          <div className="content-container cine-hero-copy py-16">
            <h1 className="font-display text-3xl font-bold text-foreground">
              Điện ảnh, ngay trong tầm tay
            </h1>
            <LoadingState label="Đang tải phim nổi bật..." />
            <div className="mt-4 flex flex-wrap gap-3">
              <Button asChild>
                <Link to="/movies">
                  Khám phá phim <ArrowRight size={18} />
                </Link>
              </Button>
              <Button asChild variant="outline">
                <Link to="/showtimes">Xem lịch chiếu</Link>
              </Button>
            </div>
          </div>
        </section>
      ) : showing.isError ? (
        <section className="cine-hero cine-hero-empty">
          <div className="content-container cine-hero-copy py-16">
            <h1 className="font-display text-3xl font-bold text-foreground">
              Điện ảnh, ngay trong tầm tay
            </h1>
            <ErrorState message="Không thể tải phim nổi bật." onRetry={() => showing.refetch()} />
            <div className="mt-4 flex flex-wrap gap-3">
              <Button asChild>
                <Link to="/movies">
                  Khám phá phim <ArrowRight size={18} />
                </Link>
              </Button>
              <Button asChild variant="outline">
                <Link to="/showtimes">Xem lịch chiếu</Link>
              </Button>
            </div>
          </div>
        </section>
      ) : (
        <Featured
          movies={showing.data?.data ?? []}
          showtimes={schedule.data?.data ?? []}
          stopped={stopped}
          setStopped={setStopped}
        />
      )}
      <div className="content-container cine-home-body">
        {showingRail?.data?.length > 0 && <RankedMovies movies={showingRail.data} />}
        <MovieRail
          id="now-showing"
          title="Phim đang chiếu"
          status="now_showing"
          result={showingRail}
          pending={showing.isPending || Boolean(showing.data && !showingRail)}
          error={showing.isError}
          refetch={showing.refetch}
          drift={!stopped}
        />
        <MovieRail
          id="coming-soon"
          title="Phim sắp chiếu"
          status="coming_soon"
          result={soonRail}
          pending={soon.isPending || Boolean(soon.data && !soonRail)}
          error={soon.isError}
          refetch={soon.refetch}
          drift={!stopped}
        />
        <TicketDivider />
        <ReferenceServices />
      </div>
    </div>
  );
}
