import { useEffect, useRef, type PointerEvent } from 'react';

const STAR =
  'M24 3l5.8 13.6L44.5 18 33.3 27.7l3.4 14.5L24 34.5 11.3 42.2l3.4-14.5L3.5 18l14.7-1.4z';
/** How far down the star must go before letting go calls the sleigh. */
const ARMED_AT = 26;

interface Props {
  /** The star is held down far enough: the lamp goes out. */
  onDark: () => void;
  /** Let go after that: the lamp catches and the sleigh comes. */
  onPull: () => void;
  onCancel: () => void;
}

/**
 * A brass star on a spring. Pull it down and let go, tap it, or press Enter. It sways now and
 * then so people notice it.
 */
export function PullCord({ onDark, onPull, onCancel }: Props) {
  const star = useRef<HTMLButtonElement>(null);
  const line = useRef<SVGPathElement>(null);
  const cord = useRef({
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    from: null as [number, number] | null,
    armed: false,
    moved: false,
    frame: 0,
    last: 0,
  });

  function draw() {
    const { x, y } = cord.current;
    const length = window.innerWidth < 1024 ? 52 : 86;
    if (star.current)
      star.current.style.transform = `translate(${x}px,${length + y - 22}px) rotate(${x * -0.25}deg)`;
    line.current?.setAttribute(
      'd',
      `M40 0Q${40 + x * 0.35} ${(length + y) * 0.55} ${40 + x} ${length + y - 18}`,
    );
  }
  function wake() {
    const c = cord.current;
    if (c.frame || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    c.last = performance.now();
    const step = (now: number) => {
      const dt = Math.min(0.03, (now - c.last) / 1000);
      c.last = now;
      if (!c.from) {
        c.vx += (-120 * c.x - 4.2 * c.vx) * dt;
        c.vy += (-420 * c.y - 15 * c.vy) * dt;
        c.x += c.vx * dt;
        c.y += c.vy * dt;
      }
      draw();
      const moving =
        c.from !== null || Math.abs(c.x) + Math.abs(c.y) + Math.abs(c.vx) + Math.abs(c.vy) > 0.4;
      c.frame = moving ? requestAnimationFrame(step) : 0;
    };
    c.frame = requestAnimationFrame(step);
  }

  useEffect(() => {
    const c = cord.current;
    draw();
    window.addEventListener('resize', draw);
    const sway = window.setInterval(() => {
      if (c.from || c.frame || document.hidden) return;
      c.vx += 26;
      wake();
    }, 4200);
    return () => {
      window.removeEventListener('resize', draw);
      window.clearInterval(sway);
      cancelAnimationFrame(c.frame);
      c.frame = 0;
    };
  }, []);

  function onPointerDown(event: PointerEvent<HTMLButtonElement>) {
    Object.assign(cord.current, {
      from: [event.clientX, event.clientY],
      armed: false,
      moved: false,
    });
    event.currentTarget.setPointerCapture(event.pointerId);
    wake();
  }
  function onPointerMove(event: PointerEvent) {
    const c = cord.current;
    if (!c.from) return;
    const down = event.clientY - c.from[1];
    c.x = Math.max(-60, Math.min(60, event.clientX - c.from[0]));
    c.y = down < 0 ? down * 0.2 : 78 * (1 - Math.exp(-down / 70));
    if (Math.abs(c.x) + Math.abs(c.y) > 4) c.moved = true;
    if (c.y > ARMED_AT && !c.armed) {
      c.armed = true;
      onDark();
    }
  }
  function letGo(cancelled: boolean) {
    const c = cord.current;
    if (!c.from) return;
    c.from = null;
    wake();
    if (!c.armed) return;
    if (cancelled) onCancel();
    else onPull();
  }
  /** Tap, Enter or Space; a real pull has already been answered when the pointer went up. */
  function onClick() {
    const c = cord.current;
    if (c.moved) {
      c.moved = false;
      return;
    }
    c.y = 34;
    wake();
    onDark();
    window.setTimeout(onPull, 140);
  }

  return (
    <div className="absolute left-0 top-0">
      <svg
        aria-hidden="true"
        className="pointer-events-none absolute -left-10 top-0 h-65 w-20 overflow-visible"
      >
        <path ref={line} fill="none" stroke="#e2b25a" strokeWidth="2.2" strokeLinecap="round" />
      </svg>
      <button
        ref={star}
        type="button"
        id="login-cord"
        aria-label="Kéo dây đèn để gọi xe tuần lộc"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={() => letGo(false)}
        onPointerCancel={() => letGo(true)}
        onClick={onClick}
        className="absolute -left-7.5 -top-2 grid size-15 cursor-grab touch-none place-items-center rounded-full drop-shadow-[0_0_12px_rgb(255_196_92/0.55)] hover:drop-shadow-[0_0_20px_rgb(255_206_110/0.95)] active:cursor-grabbing"
      >
        <svg viewBox="0 0 48 48" className="size-12" aria-hidden="true">
          <defs>
            <linearGradient id="cord-brass" x1="0" y1="0" x2="1" y2="1">
              <stop stopColor="#fff0c2" />
              <stop offset=".5" stopColor="#f0b643" />
              <stop offset="1" stopColor="#a9681a" />
            </linearGradient>
          </defs>
          <path
            d={STAR}
            fill="url(#cord-brass)"
            stroke="#7a4a10"
            strokeWidth=".8"
            strokeLinejoin="round"
          />
          <path
            d="M24 3v31.5M24 24L3.5 18M24 24l20.5-6M24 24L11.3 42.2M24 24l12.7 18.2"
            stroke="#8a5312"
            strokeOpacity=".45"
            strokeWidth=".9"
          />
        </svg>
      </button>
    </div>
  );
}
