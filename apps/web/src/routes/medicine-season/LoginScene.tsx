import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { PullCord } from './PullCord';
import { bezier, createRide, loop, type Ride } from './sleigh';
import { StirredSnow, type Beam } from './StirredSnow';

/** From this width on the projector stands in the wide picture, left of the card (Tailwind `lg`). */
const WIDE = 1024;
/** Between the lamp catching and the sleigh leaving the lens. */
const TAKE_OFF_MS = 520;
/** The sleigh passes by itself once per visit; after that only when the cord is pulled. */
let greeted = false;

/**
 * The login and registration scene (D37), Christmas all year round: an old projector in the snow
 * throws its light on the card with the form. Pulling the star makes the lamp flicker and sends
 * Santa out of the lens, round the moon and away. Everything but the cord and the bell button is
 * decoration; with reduced motion it is a still picture.
 */
export function LoginScene({ children }: { children: ReactNode }) {
  const stage = useRef<HTMLDivElement>(null);
  const air = useRef<HTMLDivElement>(null);
  const lens = useRef<HTMLSpanElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const ride = useRef<Ride | null>(null);
  const beam = useRef<Beam>({ lit: true, lensX: 0, lensY: 0, cardX: 1, cardTop: 0, cardBottom: 0 });
  const takeOff = useRef(0);
  const [lit, setLit] = useState(true);
  const [flicker, setFlicker] = useState(0);
  const [pulled, setPulled] = useState(false);

  useEffect(() => {
    beam.current.lit = lit && window.innerWidth >= WIDE;
  }, [lit]);

  const call = useCallback((quiet: boolean) => {
    setLit(true);
    setFlicker((n) => n + 1);
    window.clearTimeout(takeOff.current);
    takeOff.current = window.setTimeout(() => ride.current?.fly(quiet, !quiet), TAKE_OFF_MS);
  }, []);

  useEffect(() => {
    const box = stage.current;
    const host = air.current;
    const lensEl = lens.current;
    const cardEl = card.current;
    if (!box || !host || !lensEl || !cardEl) return;

    /** Measures where the light starts and ends; the stylesheet and the snow both use it. */
    const aim = () => {
      const from = box.getBoundingClientRect();
      const l = lensEl.getBoundingClientRect();
      const c = cardEl.getBoundingClientRect();
      const b = beam.current;
      b.lit = window.innerWidth >= WIDE;
      b.lensX = l.left - from.left;
      b.lensY = l.top - from.top;
      b.cardX = c.left - from.left + 14;
      b.cardTop = c.top - from.top + 6;
      b.cardBottom = c.bottom - from.top - 6;
      box.style.setProperty('--lens-x', `${b.lensX}px`);
      box.style.setProperty('--lens-y', `${b.lensY}px`);
      box.style.setProperty('--card-x', `${b.cardX}px`);
      box.style.setProperty('--card-top', `${b.cardTop}px`);
      box.style.setProperty('--card-bottom', `${b.cardBottom}px`);
    };

    let wasSmall = false;
    const build = () => {
      const small = window.innerWidth < WIDE;
      wasSmall = small;
      ride.current?.destroy();
      ride.current = createRide(host, {
        scale: small ? 0.3 : 0.56,
        emerge: small ? 130 : 260,
        speed: small ? [400, 250] : [760, 430],
        gifts: [0.12, 0.8],
        maxGifts: 12,
        brake: 1,
        melt: true,
        // On a phone the card's top edge is the ground; the gifts land on it.
        ground: (x, _width, height) =>
          small ? beam.current.cardTop - 6 : height * 0.945 - Math.sin(x / 210) * 8,
        points(width) {
          aim();
          const { lensX, lensY } = beam.current;
          const from = box.getBoundingClientRect();
          const moon =
            [...box.querySelectorAll('[data-moon]')]
              .map((el) => el.getBoundingClientRect())
              .find((r) => r.width > 0) ?? from;
          const mx = moon.left + moon.width / 2 - from.left;
          const my = moon.top + moon.height / 2 - from.top;
          const r = small ? Math.max(48, moon.width * 0.8) : moon.width * 0.84;
          const shift = r * 0.5;
          const cy = my + (small ? 8 : r * 0.23);
          const bottom = cy + r;
          return [
            ...bezier(
              [
                [lensX, lensY],
                [lensX + r * 1.8, lensY],
                [mx - shift / 2 - r * 1.1, bottom],
                [mx - shift / 2, bottom],
              ],
              80,
            ),
            ...loop(mx, cy, r, shift),
            ...bezier(
              [
                [mx + shift / 2, bottom],
                [mx + shift / 2 + r * 1.9, bottom],
                [Math.max(mx + r * 2, width * 0.56), my - r * 0.7],
                [width + 460, my - r * 0.3],
              ],
              80,
            ),
          ];
        },
      });
    };
    aim();
    build();
    const observer = new ResizeObserver(() => {
      if (window.innerWidth < WIDE !== wasSmall) build();
      aim();
    });
    observer.observe(box);
    observer.observe(cardEl);
    const welcome = greeted
      ? 0
      : window.setTimeout(() => {
          greeted = true;
          call(true);
        }, 900);
    return () => {
      observer.disconnect();
      window.clearTimeout(welcome);
      window.clearTimeout(takeOff.current);
      ride.current?.destroy();
      ride.current = null;
    };
  }, [call]);

  const catching = flicker ? 'login-flicker' : '';
  return (
    <div
      data-lit={lit}
      className="relative isolate grid min-h-[calc(100svh-var(--header-h))] items-start overflow-hidden lg:min-h-[max(44rem,calc(100svh-var(--header-h)))] lg:items-center"
    >
      <div ref={stage} className="login-stage absolute inset-0 -z-10">
        <div
          aria-hidden="true"
          className={`absolute inset-0 transition-[filter] duration-500 ${lit ? '' : 'brightness-50 saturate-75'}`}
        >
          <div className="login-plate-phone sm:hidden">
            <img
              src="/reference-medi-cine/art/login-sky-phone.webp"
              alt=""
              width={860}
              height={1864}
              className="size-full"
            />
            <span data-moon className="absolute left-[52%] top-[9.4%] aspect-square w-[20%]" />
          </div>
          <div className="login-plate max-sm:hidden">
            <img
              src="/reference-medi-cine/art/login-sky.webp"
              alt=""
              width={1920}
              height={1080}
              className="size-full"
            />
            <img
              src="/reference-medi-cine/art/login-front.webp"
              alt=""
              width={1920}
              height={1080}
              className="absolute inset-0 size-full max-lg:hidden"
            />
            <span data-moon className="absolute left-[34.6%] top-[16.3%] aspect-square w-[9.1%]" />
          </div>
          <div className="login-projector">
            <img
              src="/reference-medi-cine/art/login-projector.webp"
              alt=""
              width={680}
              height={736}
              className="size-full"
            />
            <div className="login-reel left-[55.2%] top-[5.3%] h-[49.5%] -translate-1/2 scale-x-[.769]">
              <img
                src="/reference-medi-cine/art/login-reel-big.webp"
                alt=""
                width={360}
                height={360}
              />
            </div>
            <div className="login-reel left-[32.7%] top-[33.2%] h-[46%] -translate-1/2 scale-x-[.769]">
              <img
                src="/reference-medi-cine/art/login-reel-small.webp"
                alt=""
                width={340}
                height={340}
              />
            </div>
            <span ref={lens} className="absolute left-[83.3%] top-[33.9%]" />
            <div
              key={flicker}
              className={`login-lens left-[83.3%] top-[33.9%] w-[74%] ${catching}`}
            />
          </div>
        </div>
        <div
          key={flicker}
          aria-hidden="true"
          className={`login-ray pointer-events-none max-lg:hidden ${catching}`}
        />
        <StirredSnow beam={beam} />
        <div ref={air} aria-hidden="true" className="pointer-events-none absolute inset-0" />
        <div className="login-projector pointer-events-none">
          <div className="pointer-events-auto absolute left-[82.6%] top-[50%]">
            <PullCord
              onDark={() => setLit(false)}
              onCancel={() => setLit(true)}
              onPull={() => {
                setPulled(true);
                call(false);
              }}
            />
            {!pulled && (
              <span
                aria-hidden="true"
                className="login-tip pointer-events-none absolute left-9 top-5 w-36 text-balance rounded-control bg-[#0b1a1c]/90 px-3 py-1.5 text-xs text-[#e4eeec] lg:top-20 lg:w-40"
              >
                Kéo ngôi sao để gọi xe tuần lộc
              </span>
            )}
          </div>
        </div>
      </div>

      <div className="pointer-events-none mx-auto w-full max-w-7xl px-4 pb-16 pt-55 lg:px-8 lg:py-12">
        <div
          ref={card}
          className="login-card pointer-events-auto mx-auto w-full max-w-md rounded-control p-5 sm:p-8 lg:mr-0"
        >
          {children}
        </div>
      </div>
    </div>
  );
}
