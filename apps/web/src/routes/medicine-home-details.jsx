import { tmdbPosterSrcSet } from '../features/movies/movie-poster.js';
import { memo, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { Film } from 'lucide-react';
import { CinemaSectionDivider } from '../components/cinema-section-divider.jsx';

const ART = '/reference-medi-cine/art/';
const PICKS = [
  '31c8deca-29ad-5c51-906b-bffb1bc1e481',
  'eed1a567-9bc3-5773-854f-4cf5fa9f383a',
  '4a642660-638c-586a-9192-c04cf3880769',
  '672f9d17-ab5d-5364-860f-a8d2ab02e7bd',
  '7ec978d8-fa65-516f-b259-aef10e71e87b',
];
const SERVICES = [
  {
    id: 'phong-imax',
    title: 'Phòng IMAX',
    text: 'Khám phá các suất chiếu theo định dạng tại rạp Cinebook.',
    image: 'service-imax.webp',
    to: '/showtimes?format=IMAX',
    label: 'Xem suất chiếu IMAX',
  },
  {
    id: 'ghe-doi',
    title: 'Ghế đôi',
    text: 'Chọn ghế phù hợp trên sơ đồ phòng chiếu, xem trước góc nhìn trong quá trình đặt vé.',
    image: 'service-duo.webp',
    to: '/showtimes',
    label: 'Chọn suất chiếu',
  },
  {
    id: 'bap-nuoc',
    title: 'Bắp nước và combo',
    text: 'Thêm combo bắp nước yêu thích trong bước xác nhận đặt vé.',
    image: 'service-corn.webp',
    to: '/movies',
    label: 'Chọn phim',
  },
  {
    id: 've-qr',
    title: 'Vé điện tử QR',
    text: 'Tra cứu đơn đặt và xuất trình vé điện tử hợp lệ khi đến rạp.',
    image: 'service-ticket.webp',
    to: '/bookings',
    label: 'Tra cứu vé',
  },
];

export function TicketDivider() {
  return (
    <div className="ticket-divider" aria-hidden="true">
      <span />
    </div>
  );
}

// Shared cap height and baseline keep all five ranks aligned with the poster.
const rankPaths = [
  'M6 26 39 2H72V122H93V150H10V122H39V42L6 63Z',
  'M3 150V125L54 67Q81 31 49 31Q33 31 33 52H2Q2 2 50 2Q98 2 98 44Q98 66 79 86L47 121H98V150Z',
  'M3 45Q5 2 51 2C104 2 110 56 78 73C113 87 105 150 50 150Q3 150 2 104H34C35 130 66 128 66 106Q66 87 40 90V62Q65 64 65 45C65 24 35 24 34 45Z',
  'M1 92 49 2H88V91H99V120H88V150H56V120H1ZM32 91H56V44Z',
  'M8 2H94V31H36L34 56C61 39 98 54 98 99Q98 150 49 150Q5 150 2 108H34C38 131 66 127 66 100C66 74 42 72 34 88L3 84Z',
];

export const RankedMovies = memo(function RankedMovies({ movies }) {
  const preferred = PICKS.flatMap((id) => movies.find((movie) => movie.id === id) ?? []);
  const picked = [...preferred, ...movies.filter((movie) => !preferred.includes(movie))].slice(
    0,
    5,
  );
  return (
    <section aria-labelledby="rank-h" className="band band-dusk cine-ranks">
      <CinemaSectionDivider id="rank-h" title="Đề xuất phim" />
      <ol>
        {picked.map((movie, i) => {
          const content = (
            <>
              <div className="cine-rank-visual">
                <svg
                  className="rank-digit"
                  viewBox="0 0 100 152"
                  aria-hidden="true"
                  fillRule="evenodd"
                >
                  <path d={rankPaths[i]} />
                  <path d={rankPaths[i]} className="rank-fill" />
                </svg>
                <div className="rank-poster">
                  {movie.posterUrl ? (
                    <img
                      src={movie.posterUrl}
                      srcSet={tmdbPosterSrcSet(movie.posterUrl)}
                      sizes="(max-width: 767px) 45vw, 300px"
                      alt=""
                      loading="lazy"
                    />
                  ) : (
                    <Film aria-hidden="true" />
                  )}
                </div>
              </div>
              <div className="cine-rank-label">
                <h3>{movie.title}</h3>
                <p>{movie.genres?.[0]?.name}</p>
              </div>
            </>
          );
          return (
            <li key={movie.id}>
              <Link className="rank cine-rank-link" to={'/movies/' + movie.id}>
                {content}
              </Link>
            </li>
          );
        })}
      </ol>
    </section>
  );
});

function ServiceImage({ image }) {
  return (
    <picture>
      <source media="(width < 768px)" srcSet={ART + image.replace('.webp', '-700.webp')} />
      <img src={ART + image} alt="" width={1400} height={1000} loading="lazy" />
    </picture>
  );
}

export function ReferenceServices() {
  const [roomy, setRoomy] = useState(() =>
    Boolean(
      window.matchMedia?.(
        '(min-width:1024px) and (min-height:608px) and (prefers-reduced-motion:no-preference)',
      )?.matches,
    ),
  );
  const [active, setActive] = useState(0);
  const host = useRef(null),
    sticky = useRef(null),
    list = useRef(null);
  useEffect(() => {
    const mq = window.matchMedia?.(
      '(min-width:1024px) and (min-height:608px) and (prefers-reduced-motion:no-preference)',
    );
    if (!mq) return;
    const update = () => setRoomy(mq.matches);
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    if (!roomy) return;
    let frame = 0;
    const read = () => {
      frame = 0;
      const a = host.current?.getBoundingClientRect(),
        b = sticky.current?.getBoundingClientRect();
      if (!a || !b || a.height <= b.height) return;
      const way =
        Math.min(0.999, Math.max(0, (b.top - a.top) / (a.height - b.height))) * SERVICES.length;
      const i = Math.floor(way);
      setActive(i);
      Array.from(list.current?.children ?? []).forEach((el, n) =>
        el.style.setProperty('--done', String(n < i ? 1 : n === i ? Math.max(0.04, way - i) : 0)),
      );
    };
    const ask = () => {
      frame ||= requestAnimationFrame(read);
    };
    ask();
    window.addEventListener('scroll', ask, { passive: true });
    window.addEventListener('resize', ask);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', ask);
      window.removeEventListener('resize', ask);
    };
  }, [roomy]);
  if (!roomy)
    return (
      <section id="dich-vu" className="cine-service-gallery">
        <h2 className="display-wide heading-rule">Dịch vụ tại rạp</h2>
        <ul>
          {SERVICES.map((service) => (
            <li key={service.id} id={service.id}>
              <ServiceImage image={service.image} />
              <h3>{service.title}</h3>
              <p>{service.text}</p>
              <Link className="cine-inline-link" to={service.to}>
                {service.label}
              </Link>
            </li>
          ))}
        </ul>
      </section>
    );
  return (
    <section ref={host} id="dich-vu" className="cine-service-walk">
      {SERVICES.map((service, i) => (
        <span
          id={service.id}
          key={service.id}
          className="service-stop"
          aria-hidden="true"
          style={{ '--at': (i + 0.4) / SERVICES.length }}
        />
      ))}
      <div ref={sticky} className="cine-service-sticky">
        <div>
          <h2 className="display-wide heading-rule">Dịch vụ tại rạp</h2>
          <ol ref={list}>
            {SERVICES.map((service, i) => (
              <li key={service.id} className="service-step" data-active={i === active || undefined}>
                <h3>
                  <button
                    onClick={() =>
                      document.getElementById(service.id)?.scrollIntoView({ behavior: 'smooth' })
                    }
                    type="button"
                    aria-expanded={i === active}
                  >
                    {service.title}
                  </button>
                </h3>
                <div
                  className="service-text"
                  inert={i !== active}
                  style={{
                    gridTemplateRows: i === active ? '1fr' : '0fr',
                    opacity: i === active ? 1 : 0,
                  }}
                >
                  <div className="overflow-hidden">
                    <p>{service.text}</p>
                    <Link className="cine-inline-link" to={service.to}>
                      {service.label}
                    </Link>
                  </div>
                </div>
              </li>
            ))}
          </ol>
        </div>
        <div className="cine-service-pictures">
          {SERVICES.map((service, i) => (
            <div key={service.id} className="service-picture" data-on={i === active || undefined}>
              <ServiceImage image={service.image} />
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
