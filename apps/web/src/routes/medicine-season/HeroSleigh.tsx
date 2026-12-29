import { useEffect, useRef, useState } from 'react';
import { bezier, createRide, loop, RUNNER_DEPTH, type Ride } from './sleigh';

/** Below this width the hero, its snow and the sleigh use the small sizes (Tailwind `lg`). */
const WIDE = 1024;
/** Contour of the snow in `ridge.webp`, as shares of its height from the top, left to right. */
const CONTOUR = [
  0.292, 0.323, 0.358, 0.419, 0.481, 0.528, 0.587, 0.631, 0.647, 0.645, 0.602, 0.546, 0.521, 0.532,
  0.559, 0.598, 0.636, 0.68, 0.715, 0.747, 0.77, 0.757, 0.697, 0.63, 0.553, 0.51, 0.449, 0.391,
  0.348, 0.328, 0.321, 0.343, 0.386, 0.343, 0.321, 0.328, 0.348, 0.391, 0.449, 0.51, 0.553, 0.63,
  0.697, 0.757, 0.77, 0.747, 0.715, 0.68, 0.635, 0.598, 0.559, 0.532, 0.521, 0.546, 0.602, 0.645,
  0.647, 0.631, 0.587, 0.528, 0.481, 0.419, 0.358, 0.323,
];

const small = () => window.innerWidth < WIDE;
/** Where the sleigh stops, and how far the ridge slides so that a flat top lies there. */
const stopX = (width: number) => (small() ? width * 0.34 : Math.max(width * 0.4, width / 2 - 130));
const ridgeShift = (width: number) => stopX(width) - (small() ? 735 : 1075);

function ground(x: number, width: number, height: number): number {
  const [tall, long] = small() ? [104, 1686] : [150, 2433];
  const place = ((((x - ridgeShift(width)) / long) % 1) + 1) % 1;
  const at = place * CONTOUR.length;
  const i = Math.floor(at);
  const share = CONTOUR[i] + (CONTOUR[(i + 1) % CONTOUR.length] - CONTOUR[i]) * (at - i);
  return height - tall + tall * share + 5;
}

/**
 * Santa's ride over the Home hero: in from the left, one full loop, then down onto the snow.
 * It plays once when Home first opens (`fly`), after the pop-up is closed (`wait`: nothing to see
 * and no music yet); later it just stands there, and a click sends it round again. With reduced
 * motion it only stands there.
 */
export function HeroSleigh({ fly, wait }: { fly: boolean; wait: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const ride = useRef<Ride | null>(null);
  const [spot, setSpot] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const host = ref.current;
    if (!host) return;
    let current: Ride | null = null;
    let wasSmall: boolean | null = null;
    const park = () => current && setSpot(current.position());

    const build = (start: boolean) => {
      current?.destroy();
      wasSmall = small();
      const scale = wasSmall ? 0.42 : 0.8;
      current = createRide(host, {
        scale,
        startScale: 0.7,
        speed: wasSmall ? [560, 330] : [980, 520],
        gifts: [0.14, 0.86],
        brake: 420,
        ground,
        points(width, height) {
          host.parentElement?.style.setProperty('--ridge-x', `${ridgeShift(width)}px`);
          const narrow = small();
          const r = narrow ? Math.min(96, width * 0.23) : Math.min(204, height * 0.27);
          const cx = width * (narrow ? 0.5 : 0.43);
          const cy = height * (narrow ? 0.3 : 0.4);
          const bottom = cy + r;
          const shift = r * 0.7;
          const endX = stopX(width);
          const slope = Math.atan2(
            ground(endX + 260 * scale, width, height) - ground(endX, width, height),
            260 * scale,
          );
          const endY = ground(endX, width, height) - RUNNER_DEPTH * scale;
          return [
            ...bezier(
              [
                [-520 * scale, height * 0.86],
                [width * 0.1, height * 0.9],
                [cx - shift / 2 - r * 1.2, bottom],
                [cx - shift / 2, bottom],
              ],
              70,
            ),
            ...loop(cx, cy, r, shift),
            ...(narrow
              ? bezier(
                  [
                    [cx + shift / 2, bottom],
                    [width * 1.5, bottom],
                    [-width * 0.7, endY],
                    [endX, endY],
                  ],
                  90,
                )
              : bezier(
                  [
                    [cx + shift / 2, bottom],
                    [cx + shift / 2 + r * 1.1, bottom],
                    [endX - 330 * Math.cos(slope), endY - 330 * Math.sin(slope)],
                    [endX, endY],
                  ],
                  90,
                )),
            [endX, endY],
            [endX + 2 * Math.cos(slope), endY + 2 * Math.sin(slope)],
          ];
        },
        onLand: park,
      });
      ride.current = current;
      if (start) {
        setSpot(null);
        current.fly();
      } else park();
    };
    build(fly && !wait);

    // Crossing the breakpoint changes every size, so the team is set up again, parked.
    const observer = new ResizeObserver(() => {
      if (small() !== wasSmall) {
        build(false);
      } else park();
    });
    observer.observe(host);
    return () => {
      observer.disconnect();
      current?.destroy();
      ride.current = null;
    };
  }, [fly, wait]);

  return (
    <div
      ref={ref}
      className={`pointer-events-none absolute inset-0 z-10 overflow-hidden ${wait ? 'invisible' : ''}`}
    >
      {spot && (
        <button
          type="button"
          id="sleigh-again"
          aria-label="Cho ông già Noel bay thêm một vòng"
          title="Bay thêm một vòng"
          style={{ left: spot.x, top: spot.y }}
          onPointerEnter={() => ride.current?.nudge()}
          onClick={() => {
            setSpot(null);
            ride.current?.fly(false, true);
          }}
          className="pointer-events-auto absolute z-10 h-14 w-28 -translate-x-1/2 -translate-y-1/2 rounded-control focus-visible:ring-2 focus-visible:ring-primary lg:h-26 lg:w-48"
        />
      )}
    </div>
  );
}
