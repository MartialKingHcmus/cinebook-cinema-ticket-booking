/**
 * The sleigh ride (D37): reindeer and sleigh run on one track like roller-coaster cars. Every
 * car takes the direction of the track at its own place, so in the loop the whole team really
 * goes upside down. Cars are elements, reins, light trail and gifts are one canvas.
 */
type Point = [x: number, y: number];
type Pose = [x: number, y: number, angle: number];

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (v: number) => Math.min(1, Math.max(0, v));

export function bezier(p: [Point, Point, Point, Point], steps = 60): Point[] {
  const at = (t: number, k: 0 | 1) => {
    const u = 1 - t;
    return (
      u * u * u * p[0][k] + 3 * u * u * t * p[1][k] + 3 * u * t * t * p[2][k] + t * t * t * p[3][k]
    );
  };
  return Array.from({ length: steps }, (_, i): Point => [at(i / steps, 0), at(i / steps, 1)]);
}

/** A circle entered and left at its lowest point, heading right; `shift` moves the exit along so the team clears its own tail. */
export function loop(cx: number, cy: number, r: number, shift: number, steps = 120): Point[] {
  return Array.from({ length: steps }, (_, i): Point => {
    const k = i / steps;
    const turn = k * Math.PI * 2;
    return [cx + shift * (k * k * (3 - 2 * k) - 0.5) + r * Math.sin(turn), cy + r * Math.cos(turn)];
  });
}

/** Position and direction at a distance along the points; straight on before the start and after the end. */
function track(points: Point[]) {
  const reach = [0];
  for (let i = 1; i < points.length; i++)
    reach.push(
      reach[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]),
    );
  const total = reach[reach.length - 1];
  const beyond = (a: Point, b: Point, from: Point, d: number): Pose => {
    const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
    return [from[0] + d * Math.cos(angle), from[1] + d * Math.sin(angle), angle];
  };
  return {
    total,
    at(d: number): Pose {
      const n = points.length;
      if (d <= 0) return beyond(points[0], points[1], points[0], d);
      if (d >= total) return beyond(points[n - 2], points[n - 1], points[n - 1], d - total);
      let lo = 0;
      let hi = n - 1;
      while (hi - lo > 1) {
        const middle = (lo + hi) >> 1;
        if (reach[middle] <= d) lo = middle;
        else hi = middle;
      }
      const k = (d - reach[lo]) / (reach[hi] - reach[lo]);
      const [a, b, before, after] = [
        points[lo],
        points[hi],
        points[Math.max(0, lo - 1)],
        points[Math.min(n - 1, hi + 1)],
      ];
      const from = Math.atan2(b[1] - before[1], b[0] - before[0]);
      let turn = Math.atan2(after[1] - a[1], after[0] - a[0]) - from;
      while (turn > Math.PI) turn -= 2 * Math.PI;
      while (turn < -Math.PI) turn += 2 * Math.PI;
      return [mix(a[0], b[0], k), mix(a[1], b[1], k), from + turn * k];
    },
  };
}

const WRAPS = [
  ['#2f9b98', '#0f4347'],
  ['#dc3850', '#70101f'],
  ['#f4f9fa', '#9ab6c0'],
  ['#f0bf57', '#a36a18'],
];

/** A wrapped parcel, drawn once per colour. */
function parcel([light, dark]: string[], index: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 96;
  const g = canvas.getContext('2d')!;
  const paper = g.createLinearGradient(14, 20, 82, 88);
  paper.addColorStop(0, light);
  paper.addColorStop(1, dark);
  g.fillStyle = paper;
  g.beginPath();
  g.roundRect(16, 28, 64, 56, 5);
  g.fill();
  g.fillStyle = 'rgba(0,0,0,.18)';
  g.fillRect(62, 28, 18, 56);
  const [ribbon, shine] = index === 3 ? ['#b3203a', '#e2566b'] : ['#f3c767', '#ffe9ad'];
  g.fillStyle = ribbon;
  g.fillRect(42, 28, 12, 56);
  g.fillRect(16, 48, 64, 11);
  g.fillStyle = shine;
  g.fillRect(44, 28, 3, 56);
  g.fillRect(16, 49, 64, 2.5);
  g.strokeStyle = ribbon;
  g.lineWidth = 6;
  g.beginPath();
  g.moveTo(48, 28);
  g.bezierCurveTo(18, -2, 10, 34, 48, 28);
  g.bezierCurveTo(86, 34, 78, -2, 48, 28);
  g.stroke();
  return canvas;
}

/** A warm point of light, drawn once and stamped for every spark. */
function sparkStamp(): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 32;
  const g = canvas.getContext('2d')!;
  const light = g.createRadialGradient(16, 16, 0, 16, 16, 16);
  light.addColorStop(0, 'rgb(255,240,200)');
  light.addColorStop(0.3, 'rgba(255,200,100,.5)');
  light.addColorStop(1, 'rgba(255,170,60,0)');
  g.fillStyle = light;
  g.fillRect(0, 0, 32, 32);
  return canvas;
}

/** Size of each drawing, the point it turns around, and where the reins are tied. */
interface Shape {
  className: string;
  w: number;
  h: number;
  px: number;
  py: number;
}
const SLED: Shape = { className: 'sleigh-sled', w: 230, h: 160, px: 112, py: 104 };
const DEER: Shape = { className: 'sleigh-deer', w: 170, h: 150, px: 79, py: 84 };
const HAND: Point = [191, 44];
const TOW: Point = [204, 114];
const COLLAR: Point = [112, 70];
/** From the sleigh's turning point down to the ground under its runners. */
export const RUNNER_DEPTH = 50;
const GALLOP_FRAMES = 4;
const STANDING_FRAME = 3;

interface Car {
  el: HTMLElement;
  shape: Shape;
  x: number;
  y: number;
  angle: number;
  scale: number;
  shown: boolean;
}
interface Gift {
  x: number;
  y: number;
  vx: number;
  vy: number;
  spin: number;
  angle: number;
  size: number;
  wrap: number;
  parachute: boolean;
  age: number;
  phase: number;
  alpha: number;
  resting: boolean;
}
interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  life: number;
}

export interface RideOptions {
  /** Track for the current size of the host. */
  points: (width: number, height: number) => Point[];
  /** Height of the ground at x, where gifts land. */
  ground: (x: number, width: number, height: number) => number;
  scale: number;
  deer?: number;
  /** Speed at the lowest and at the highest part of the track, px/s. */
  speed: [low: number, high: number];
  /** Share of the track between which gifts are thrown. */
  gifts: [from: number, to: number];
  maxGifts?: number;
  /** Distance before the end over which the team slows down. */
  brake?: number;
  /** Scale at the start of the track (it grows to 1 on the way). */
  startScale?: number;
  /** Instead of `startScale`: cars appear from a point over this distance. */
  emerge?: number;
  /** Stay in the air at the end, bobbing, instead of standing on the ground. */
  hover?: boolean;
  /** Landed gifts fade away. */
  melt?: boolean;
  onLand?: () => void;
}

export interface Ride {
  /** `quiet`: without bells, for a ride nobody asked for. */
  fly: (quiet?: boolean, requested?: boolean) => void;
  nudge: () => void;
  /** Where the sleigh stands, relative to the host; null while it flies. */
  position: () => { x: number; y: number } | null;
  destroy: () => void;
}

export function createRide(host: HTMLElement, options: RideOptions): Ride {
  const {
    scale,
    deer = 3,
    maxGifts = 18,
    brake = 360,
    startScale = 0.82,
    emerge,
    hover = false,
    melt = false,
  } = options;
  let still =
    window.matchMedia('(prefers-reduced-motion: reduce)').matches &&
    new URLSearchParams(window.location.search).get('motion') !== 'on';
  const layer = document.createElement('div');
  layer.className = 'sleigh-ride';
  layer.setAttribute('aria-hidden', 'true');
  const canvas = document.createElement('canvas');
  const g = canvas.getContext('2d')!;
  layer.append(canvas);

  const wraps = WRAPS.map(parcel);
  const glow = sparkStamp();
  const cars: Car[] = [SLED, ...Array.from({ length: deer }, () => DEER)].map((shape, i) => {
    const el = document.createElement('div');
    el.className = `sleigh-car ${shape.className} ${i === deer ? 'sleigh-lead' : ''}`;
    el.style.cssText = `width:${shape.w}px;height:${shape.h}px;transform-origin:${shape.px}px ${shape.py}px`;
    layer.append(el);
    return { el, shape, x: 0, y: 0, angle: 0, scale, shown: true };
  });
  host.append(layer);

  let width = 0;
  let height = 0;
  let path = track([
    [0, 0],
    [1, 0],
  ]);
  let frame = 0;
  let last = 0;
  let distance = 0;
  let gait = 0;
  let flying = false;
  let trotLeft = 0;
  let silent = false;
  let bell = 0;
  let nextGift = 0;
  const gifts: Gift[] = [];
  const sparks: Spark[] = [];
  /** How far ahead of the sleigh each reindeer runs. */
  const lead = (i: number) => (i ? (150 + (i - 1) * 118) * scale : 0);

  function measure() {
    width = host.clientWidth;
    height = host.clientHeight;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    path = track(options.points(width, height));
  }

  /** A point of a drawing, in the host's coordinates. */
  function anchor(car: Car, [x, y]: Point): Point {
    const dx = (x - car.shape.px) * car.scale;
    const dy = (y - car.shape.py) * car.scale;
    return [
      car.x + dx * Math.cos(car.angle) - dy * Math.sin(car.angle),
      car.y + dx * Math.sin(car.angle) + dy * Math.cos(car.angle),
    ];
  }

  function pose() {
    const running = flying || trotLeft > 0 || hover;
    cars.forEach((car, i) => {
      const [x, y, angle] = path.at(distance + lead(i));
      const out = emerge ? clamp((distance + lead(i)) / emerge) : 1;
      const size =
        scale * (emerge ? mix(0.06, 1, out) : mix(startScale, 1, clamp(distance / path.total)));
      const wave = gait * Math.PI * 2 - i * 1.5;
      const bob = running ? Math.sin(wave) * (i ? 4 : 1.6) * scale : 0;
      car.x = x + bob * Math.sin(angle);
      car.y = y + bob * Math.cos(angle);
      car.angle = angle + (running && i ? Math.sin(wave + 1) * 0.055 : 0);
      car.scale = size;
      car.shown = out > 0;
      car.el.style.opacity = String(clamp(out * 4));
      car.el.style.transform = `translate(${(car.x - car.shape.px).toFixed(2)}px,${(car.y - car.shape.py).toFixed(2)}px) rotate(${car.angle.toFixed(4)}rad) scale(${size.toFixed(4)})`;
      if (i) {
        const step = running
          ? Math.floor((gait + i * 0.37) * GALLOP_FRAMES) % GALLOP_FRAMES
          : STANDING_FRAME;
        car.el.style.backgroundPosition = `${-step * DEER.w}px 0`;
      }
    });
  }

  function paintTrail() {
    if (!flying || !cars[0].shown) return;
    const pieces = 46;
    const length = 420 * scale + 120;
    const below = 34 * scale;
    g.globalCompositeOperation = 'lighter';
    for (let i = 0; i < pieces; i++) {
      const a = path.at(distance - 60 * scale - (length * i) / pieces);
      const b = path.at(distance - 60 * scale - (length * (i + 1)) / pieces);
      const fade = 1 - i / pieces;
      g.strokeStyle = `rgba(255,212,130,${0.34 * fade * fade})`;
      g.lineWidth = 5 * fade * scale + 0.4;
      g.beginPath();
      g.moveTo(a[0] - Math.sin(a[2]) * below, a[1] + Math.cos(a[2]) * below);
      g.lineTo(b[0] - Math.sin(b[2]) * below, b[1] + Math.cos(b[2]) * below);
      g.stroke();
    }
    g.globalCompositeOperation = 'source-over';
  }

  function paintReins() {
    const rope = (a: Point, b: Point, down: number, sag: number, thick: number, colour: string) => {
      g.strokeStyle = colour;
      g.lineWidth = thick * Math.max(0.7, scale * 1.4);
      g.beginPath();
      g.moveTo(...a);
      g.quadraticCurveTo(
        (a[0] + b[0]) / 2 + Math.cos(down) * sag * scale * 1.6,
        (a[1] + b[1]) / 2 + Math.sin(down) * sag * scale * 1.6,
        ...b,
      );
      g.stroke();
    };
    for (let i = 1; i < cars.length; i++) {
      if (!cars[i - 1].shown) continue;
      const collar = anchor(cars[i], COLLAR);
      const down = cars[i].angle + Math.PI / 2;
      rope(
        i === 1 ? anchor(cars[0], TOW) : anchor(cars[i - 1], COLLAR),
        collar,
        down,
        7,
        1.8,
        '#7c1a2b',
      );
      if (i === cars.length - 1) rope(anchor(cars[0], HAND), collar, down, 12, 1.2, '#e9bb55');
    }
  }

  function paintSparks() {
    g.globalCompositeOperation = 'lighter';
    for (const s of sparks) {
      const r = s.r * s.life * 3;
      g.globalAlpha = Math.min(1, s.life);
      g.drawImage(glow, s.x - r, s.y - r, r * 2, r * 2);
    }
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';
  }

  function paintParachute(gift: Gift) {
    const r = gift.size * 0.95;
    const top = -gift.size * 1.75;
    g.save();
    g.rotate(Math.sin(gift.age * 2.2 + gift.phase) * 0.16);
    const cloth = g.createLinearGradient(-r, 0, r, 0);
    cloth.addColorStop(0, '#fff');
    cloth.addColorStop(0.5, '#e9f2f4');
    cloth.addColorStop(1, '#b9ced6');
    g.strokeStyle = 'rgba(255,255,255,.55)';
    g.lineWidth = 0.8;
    for (const x of [-1, -0.35, 0.35, 1]) {
      g.beginPath();
      g.moveTo(x * r, top);
      g.lineTo(0, -gift.size * 0.35);
      g.stroke();
    }
    g.fillStyle = cloth;
    g.beginPath();
    g.arc(0, top, r, Math.PI, 0);
    g.quadraticCurveTo(r * 0.67, top - r * 0.2, r * 0.34, top);
    g.quadraticCurveTo(0, top - r * 0.2, -r * 0.34, top);
    g.quadraticCurveTo(-r * 0.67, top - r * 0.2, -r, top);
    g.fill();
    g.fillStyle = 'rgba(214,52,76,.92)';
    g.beginPath();
    g.ellipse(0, top, r * 0.34, r * 0.99, 0, Math.PI, 0);
    g.fill();
    g.restore();
  }

  function paint() {
    g.clearRect(0, 0, width, height);
    paintTrail();
    paintReins();
    paintSparks();
    for (const gift of gifts) {
      g.save();
      g.globalAlpha = gift.alpha;
      g.translate(gift.x, gift.y);
      if (gift.parachute && !gift.resting) paintParachute(gift);
      g.rotate(gift.angle);
      g.drawImage(wraps[gift.wrap], -gift.size / 2, -gift.size / 2, gift.size, gift.size);
      g.restore();
    }
  }

  function throwGift(angle: number, speed: number) {
    const [x, y] = anchor(cars[0], [40, 30]);
    gifts.push({
      x,
      y,
      vx: Math.cos(angle) * speed * 0.35 + (Math.random() - 0.5) * 150,
      vy: Math.sin(angle) * speed * 0.25 - 60,
      spin: (Math.random() - 0.5) * 7,
      angle: Math.random() * 6,
      size: (38 + Math.random() * 20) * scale,
      wrap: Math.floor(Math.random() * WRAPS.length),
      parachute: Math.random() < 0.34,
      age: 0,
      phase: Math.random() * 6,
      alpha: 1,
      resting: false,
    });
  }

  function fall(dt: number) {
    for (let i = sparks.length; i--;) {
      const s = sparks[i];
      s.life -= dt * 0.75;
      if (s.life <= 0) {
        sparks.splice(i, 1);
        continue;
      }
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.vy += 26 * dt;
    }
    for (let i = gifts.length; i--;) {
      const gift = gifts[i];
      gift.age += dt;
      if (gift.resting) {
        if (melt && (gift.alpha -= dt * 0.25) <= 0) gifts.splice(i, 1);
        continue;
      }
      const sway = Math.sin(gift.age * 2.2 + gift.phase);
      gift.vy = Math.min(gift.parachute ? 128 : 420, gift.vy + 340 * dt);
      gift.vx *= Math.exp(-dt * (gift.parachute ? 1.6 : 0.35));
      gift.x += (gift.vx + (gift.parachute ? sway * 16 : 0)) * dt;
      gift.y += gift.vy * dt;
      gift.angle = gift.parachute ? sway * 0.16 : gift.angle + gift.spin * dt;
      const floor = options.ground(gift.x, width, height) - gift.size * 0.3;
      if (gift.y < floor) continue;
      gift.y = floor;
      gift.resting = true;
      gift.angle = ((gift.angle + Math.PI / 4) % (Math.PI / 2)) * 0.25 - 0.1;
      for (let n = 0; n < 5; n++) {
        sparks.push({
          x: gift.x + (Math.random() - 0.5) * gift.size,
          y: gift.y + gift.size * 0.4,
          vx: (Math.random() - 0.5) * 60,
          vy: -30 - Math.random() * 40,
          r: 1.4,
          life: 0.5,
        });
      }
    }
  }

  function ring(dt: number, level = 1) {
    bell += dt * 4.3;
    if (bell < 1) return;
    bell %= 1;
  }

  function advance(dt: number) {
    const [, y, angle] = path.at(distance);
    const [low, high] = options.speed;
    // Faster at the bottom than at the top, as if gravity helped.
    const climb = clamp((height * 0.72 - y) / (height * 0.6));
    const left = path.total - distance;
    const speed =
      Math.sqrt(mix(low * low, high * high, climb)) * Math.min(1, Math.sqrt(left / brake) + 0.03);
    distance = Math.min(path.total, distance + speed * dt);
    gait += dt * mix(1.5, 2.5, speed / low);
    if (cars[0].shown) {
      for (let i = 0; i < 2; i++) {
        const [sx, sy] = anchor(cars[0], [20 + Math.random() * 40, 148]);
        sparks.push({
          x: sx,
          y: sy,
          vx: -Math.cos(angle) * 40 + (Math.random() - 0.5) * 40,
          vy: -Math.sin(angle) * 40 + Math.random() * 30,
          r: (1.4 + Math.random() * 2.4) * Math.max(0.6, scale * 1.3),
          life: 0.6 + Math.random() * 0.4,
        });
      }
    }
    ring(dt);
    const share = distance / path.total;
    nextGift -= dt;
    if (
      share > options.gifts[0] &&
      share < options.gifts[1] &&
      nextGift <= 0 &&
      gifts.length < maxGifts
    ) {
      nextGift = 0.16 + Math.random() * 0.16;
      throwGift(angle, speed);
    }
    if (path.total - distance < 1) land();
  }

  function land() {
    flying = false;
    distance = path.total;
    options.onLand?.();
  }

  function tick(now: number) {
    const dt = Math.min(0.034, (now - last) / 1000 || 0);
    last = now;
    if (flying) advance(dt);
    else if (trotLeft > 0) {
      gait += dt * 2;
      trotLeft -= dt;
      ring(dt, 0.7);
    } else if (hover) gait += dt * 1.25;
    fall(dt);
    pose();
    paint();
    const busy =
      flying ||
      trotLeft > 0 ||
      hover ||
      sparks.length > 0 ||
      gifts.some((gift) => !gift.resting || melt);
    frame = busy ? requestAnimationFrame(tick) : 0;
  }
  function run() {
    if (frame || still || document.hidden) return;
    last = performance.now();
    frame = requestAnimationFrame(tick);
  }

  function resize() {
    const share = distance / path.total;
    measure();
    distance = share * path.total;
    // Gifts already on the ground keep their place on it.
    for (const gift of gifts)
      if (gift.resting) gift.y = options.ground(gift.x, width, height) - gift.size * 0.3;
    pose();
    paint();
  }
  function visibility() {
    cancelAnimationFrame(frame);
    frame = 0;
    if (!document.hidden) run();
  }

  measure();
  distance = path.total;
  pose();
  paint();
  if (hover) run();
  const observer = new ResizeObserver(resize);
  observer.observe(host);
  document.addEventListener('visibilitychange', visibility);

  return {
    fly(quiet = false, requested = false) {
      if (requested) still = false;
      if (still) {
        options.onLand?.();
        return;
      }
      gifts.length = 0;
      distance = emerge ? -lead(deer) : 0;
      flying = true;
      trotLeft = 0;
      bell = 0.6;
      nextGift = 0;
      silent = quiet;
      run();
    },
    nudge() {
      if (still || flying) return;
      silent = false;
      trotLeft = 1.8;
      run();
    },
    position: () => (flying ? null : { x: cars[0].x, y: cars[0].y }),
    destroy() {
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener('visibilitychange', visibility);
      layer.remove();
    },
  };
}
