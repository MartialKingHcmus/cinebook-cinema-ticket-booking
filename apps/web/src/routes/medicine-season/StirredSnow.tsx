import { useEffect, useRef, type RefObject } from 'react';

/** Where the projector's light runs, in the scene's own coordinates. */
export interface Beam {
  lit: boolean;
  lensX: number;
  lensY: number;
  cardX: number;
  cardTop: number;
  cardBottom: number;
}
interface Flake {
  x: number;
  y: number;
  r: number;
  phase: number;
  vx: number;
  vy: number;
  fall: number;
  glow: number;
}

/** Reach of the pointer's draught, px. */
const REACH = 150;
const limit = (v: number, most: number) => Math.max(-most, Math.min(most, v));

function stamp(stops: [number, string][]): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 48;
  const g = canvas.getContext('2d')!;
  const light = g.createRadialGradient(24, 24, 0, 24, 24, 24);
  for (const [at, colour] of stops) light.addColorStop(at, colour);
  g.fillStyle = light;
  g.fillRect(0, 0, 48, 48);
  return canvas;
}

/**
 * Snow in front of the login scene. The pointer stirs it: flakes near it are pushed along and
 * glow gold for a moment; inside the projector's light every flake turns warm.
 */
export function StirredSnow({ beam }: { beam: RefObject<Beam> }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const g = canvas?.getContext('2d');
    if (!canvas || !g || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const white = stamp([
      [0, '#fff'],
      [0.35, 'rgba(255,255,255,.85)'],
      [1, 'rgba(255,255,255,0)'],
    ]);
    const gold = stamp([
      [0, '#fffbe9'],
      [0.22, '#ffdc8e'],
      [0.5, 'rgba(255,186,82,.4)'],
      [1, 'rgba(255,170,60,0)'],
    ]);
    const pointer = { x: -999, y: -999, vx: 0, vy: 0, at: 0 };
    let width = 0;
    let height = 0;
    let flakes: Flake[] = [];
    let frame = 0;
    let last = 0;

    const resize = () => {
      const ratio = Math.min(1.5, window.devicePixelRatio || 1);
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      canvas.width = width * ratio;
      canvas.height = height * ratio;
      g.setTransform(ratio, 0, 0, ratio, 0, 0);
      flakes = Array.from({ length: Math.round(Math.min(210, width / 7)) }, () => ({
        x: Math.random() * width,
        y: Math.random() * height,
        r: 0.8 + Math.random() ** 2.2 * 3.2,
        phase: Math.random() * 6.3,
        vx: 0,
        vy: 0,
        fall: 18 + Math.random() * 34,
        glow: 0,
      }));
    };
    const move = (event: PointerEvent) => {
      const box = canvas.getBoundingClientRect();
      const x = event.clientX - box.left;
      const y = event.clientY - box.top;
      const dt = Math.max(8, event.timeStamp - pointer.at);
      if (pointer.x > -900) {
        pointer.vx = ((x - pointer.x) / dt) * 1000;
        pointer.vy = ((y - pointer.y) / dt) * 1000;
      }
      Object.assign(pointer, { x, y, at: event.timeStamp });
    };

    const draw = (now: number) => {
      const dt = Math.min(0.034, (now - last) / 1000);
      last = now;
      const { lit, lensX, lensY, cardX, cardTop, cardBottom } = beam.current;
      const stirring = now - pointer.at < 120;
      g.clearRect(0, 0, width, height);
      for (const f of flakes) {
        const dx = f.x - pointer.x;
        const dy = f.y - pointer.y;
        const distance = Math.hypot(dx, dy);
        if (stirring && distance < REACH) {
          const pull = (1 - distance / REACH) ** 1.5;
          // Along with the pointer, plus a little swirl around it.
          f.vx += (limit(pointer.vx, 900) * 5 - (dy / REACH) * 420) * pull * dt;
          f.vy += (limit(pointer.vy, 700) * 5 + (dx / REACH) * 420) * pull * dt;
          f.glow = Math.min(1, f.glow + pull * 0.5);
        }
        f.vx *= Math.exp(-dt * 2.2);
        f.vy *= Math.exp(-dt * 2.6);
        f.glow = Math.max(0, f.glow - dt * 0.55);
        f.phase += dt * 0.6;
        f.x += (Math.sin(f.phase) * 14 + f.vx) * dt;
        f.y += (f.fall * (0.6 + f.r * 0.3) + f.vy) * dt;
        if (f.y > height + 8) {
          f.y = -8;
          f.x = Math.random() * width;
        }
        if (f.x < -12) f.x = width + 10;
        else if (f.x > width + 12) f.x = -10;

        const along = (f.x - lensX) / (cardX - lensX);
        const inLight =
          lit &&
          along > 0.02 &&
          along < 1 &&
          f.y > lensY + (cardTop - lensY) * along &&
          f.y < lensY + (cardBottom - lensY) * along;
        const warm = Math.max(f.glow, inLight ? 0.85 - along * 0.35 : 0);
        const size = f.r * (f.r > 2.6 ? 4.6 : 3.2);
        if (warm < 0.98) {
          g.globalAlpha = (0.28 + f.r * 0.17) * (1 - warm * 0.7);
          g.drawImage(white, f.x - size / 2, f.y - size / 2, size, size);
        }
        if (warm > 0.02) {
          const halo = size * (1.5 + f.glow * 1.1);
          g.globalAlpha = warm;
          g.drawImage(gold, f.x - halo / 2, f.y - halo / 2, halo, halo);
        }
      }
      frame = requestAnimationFrame(draw);
    };
    const sync = () => {
      cancelAnimationFrame(frame);
      if (document.hidden) return;
      last = performance.now();
      frame = requestAnimationFrame(draw);
    };

    const observer = new ResizeObserver(resize);
    resize();
    sync();
    observer.observe(canvas);
    window.addEventListener('pointermove', move, { passive: true });
    document.addEventListener('visibilitychange', sync);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('pointermove', move);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [beam]);

  return (
    <canvas
      ref={ref}
      aria-hidden="true"
      data-snow
      className="pointer-events-none absolute inset-0 size-full"
    />
  );
}
