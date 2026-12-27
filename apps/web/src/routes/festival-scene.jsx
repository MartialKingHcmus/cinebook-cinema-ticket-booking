import { useContext, useEffect, useRef } from 'react';
import { TetMotionContext } from '../app/tet-motion-context.js';
import { lionPath } from './lion-path.js';

const rideDuration = 4700;
let hasPlayed = false;

function flower(ctx, size, lit) {
  ctx.fillStyle = lit ? '#fff3a5' : '#ffc442';
  for (let i = 0; i < 5; i++) {
    ctx.rotate(Math.PI * 0.4);
    ctx.beginPath();
    ctx.ellipse(0, -size * 0.53, size * 0.39, size * 0.51, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = '#ca4817';
  ctx.beginPath();
  ctx.arc(0, 0, size * 0.24, 0, Math.PI * 2);
  ctx.fill();
}

function measureBeam(host, canvas, mouth, card) {
  const origin = canvas.getBoundingClientRect();
  const source = mouth.getBoundingClientRect();
  const target = card.getBoundingClientRect();
  const x = source.left - origin.left;
  const y = source.top - origin.top;
  const mobile = window.innerWidth < 1024;
  const edge = mobile ? target.top - origin.top : target.left - origin.left;
  const start = mobile ? target.left - origin.left : target.top - origin.top;
  const end = start + (mobile ? target.width : target.height);
  const point = (a, b) => (mobile ? b + 'px ' + a + 'px' : a + 'px ' + b + 'px');
  const from = mobile ? y : x;
  const center = mobile ? x : y;
  host.style.setProperty('--mouth-x', x + 'px');
  host.style.setProperty('--mouth-y', y + 'px');
  host.style.setProperty(
    '--fan',
    [
      point(from, center - 7),
      point(edge + 2, start + 8),
      point(edge + 2, end - 8),
      point(from, center + 7),
    ].join(','),
  );
  return (px, py) => {
    const t = ((mobile ? py : px) - from) / (edge - from);
    const across = mobile ? px : py;
    return (
      t > 0 &&
      t < 1 &&
      across > center + (start - center) * t &&
      across < center + (end - center) * t
    );
  };
}

// Ease the final approach to zero velocity without slowing the loop.
function travel(progress) {
  const coast = progress + 0.12 * Math.sin(progress * Math.PI);
  const t = Math.max(0, (progress - 0.84) / 0.16);
  return coast + (1 - coast) * t * t;
}

function drawTeam(ctx, path, size, elapsed, hover) {
  const progress = Math.min(elapsed / rideDuration, 1);
  const distance = path.total * travel(progress);
  const moving = progress < 1;
  const stride = Math.min(1, (1 - progress) / 0.12);
  const bounce = Math.sin(Math.PI * Math.max(0, (progress - 0.94) / 0.06)) ** 2;
  const poses = [0, 1].map((index) => {
    const [x, y, angle] = path.at(distance - index * size * 0.88);
    const phase = elapsed / 93 - index * 1.5;
    const hop = moving
      ? size * (Math.abs(Math.sin(phase)) * 0.13 * stride + 0.036 * bounce)
      : hover
        ? 6
        : 0;
    return {
      x,
      y: y - hop + index * size * 0.055,
      angle: angle + (moving ? 0.08 * Math.cos(phase) * stride : 0),
    };
  });
  for (let i = 1; i <= 7; i++) {
    const age = progress - i * 0.103;
    if (age < 0 || age > 0.23) continue;
    const [x, y] = path.at(path.total * travel(progress - age));
    ctx.save();
    ctx.translate(x + age * 75, y + age * age * 3400);
    ctx.rotate(age * 10);
    ctx.globalAlpha = 1 - age / 0.23;
    if (i % 2) {
      ctx.fillStyle = '#c7211a';
      ctx.fillRect(-8, -12, 16, 24);
      ctx.strokeStyle = '#ffca60';
      ctx.strokeRect(-8, -12, 16, 24);
    }
    flower(ctx, i % 2 ? 5 : 9, true);
    ctx.restore();
  }
  return poses;
}

export function FestivalScene({ login = false, stopped = false, burst = 0, ambient = false }) {
  const enabled = useContext(TetMotionContext);
  const canvas = useRef(null);
  const replay = useRef(null);
  const paused = useRef(stopped);
  useEffect(() => {
    paused.current = stopped;
  }, [stopped]);

  useEffect(() => {
    const layer = canvas.current;
    const ctx = layer.getContext('2d');
    if (!ctx) return;
    const host = layer.parentElement;
    const button = replay.current;
    const lions = button?.querySelectorAll('img');
    const scope = ambient ? host.closest('.cine-app') : host;
    const mouth = scope.querySelector('.tet-mouth');
    const card = scope.querySelector('.login-card');
    const reduced = () => !enabled;
    host.dataset.motion = reduced() ? 'off' : 'on';
    let elapsed = hasPlayed || reduced() ? rideDuration : 0;
    let width, height, size, path, inBeam, particles;
    let frame,
      last = 0,
      visible = true;
    const pointer = { x: 0, y: 0, at: -Infinity };

    function paint(now, dt) {
      ctx.clearRect(0, 0, width, height);
      if (button) {
        const poses = drawTeam(ctx, path, size, elapsed, button.matches(':hover'));
        const parked = path.at(path.total);
        const left = parked[0] - size * 1.3;
        const top = parked[1] - size * 0.34;
        poses.forEach(({ x, y, angle }, i) => {
          lions[i].style.transform =
            'translate(' +
            (x - left) +
            'px,' +
            (y - top) +
            'px) translate(-50%,-50%) rotate(' +
            angle +
            'rad)';
        });
        button.disabled = elapsed < rideDuration || reduced() || paused.current;
      }
      if (reduced()) return;
      if (!ambient) return;
      for (const p of particles) {
        const dx = p.x - pointer.x,
          dy = p.y - pointer.y;
        const distance = Math.hypot(dx, dy);
        if (now - pointer.at < 120 && distance < 85) {
          p.vx = dx * 3;
          p.vy = dy * 2;
          p.glow = 1;
        }
        p.x += (Math.sin(now / 1300 + p.phase) * 16 + p.vx) * dt;
        p.y += (p.speed + p.vy) * dt;
        p.vx *= Math.exp(-4 * dt);
        p.vy *= Math.exp(-4 * dt);
        p.glow = Math.max(0, p.glow - dt);
        if (p.y > height + 10) {
          p.y = -10;
          p.x = Math.random() * width;
        }
        const lit = p.glow > 0 || inBeam?.(p.x, p.y);
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.phase + (now * p.speed) / 65000);
        ctx.globalAlpha = lit ? 0.98 : 0.36 + p.size * 0.055;
        flower(ctx, p.size, lit);
        ctx.restore();
      }
    }
    function resize() {
      width = layer.clientWidth;
      height = layer.clientHeight;
      const scale = Math.min(window.devicePixelRatio || 1, 2);
      layer.width = Math.round(width * scale);
      layer.height = Math.round(height * scale);
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      if (login || (ambient && mouth && card)) inBeam = measureBeam(host, layer, mouth, card);
      else if (!ambient) {
        size = Math.max(72, Math.min(width * 0.108, 148));
        path = lionPath(width, height, size);
        host.style.setProperty('--lion-size', size + 'px');
        const [x, y] = path.at(path.total);
        button.style.left = x - size * 1.3 + 'px';
        button.style.top = y - size * 0.34 + 'px';
      }
      particles = Array.from({ length: Math.min(100, Math.round(width / 13)) }, () => ({
        x: Math.random() * width,
        y: Math.random() * height,
        size: 2 + Math.random() * 5,
        speed: 25 + Math.random() * 46,
        phase: Math.random() * Math.PI * 2,
        vx: 0,
        vy: 0,
        glow: 0,
      }));
      paint(performance.now(), 0);
    }
    function tick(now) {
      const dt = last ? Math.min((now - last) / 1000, 0.05) : 0;
      last = now;
      if (paused.current && button) button.disabled = true;
      if (!paused.current) {
        elapsed += dt * 1000;
        if (button && elapsed >= rideDuration) hasPlayed = true;
        paint(now, dt);
      }
      frame = requestAnimationFrame(tick);
    }
    function sync() {
      cancelAnimationFrame(frame);
      last = 0;
      host.dataset.motion = reduced() ? 'off' : 'on';
      if (reduced()) elapsed = rideDuration;
      paint(performance.now(), 0);
      if (!document.hidden && visible && !reduced()) frame = requestAnimationFrame(tick);
    }
    function move(event) {
      const rect = layer.getBoundingClientRect();
      pointer.x = event.clientX - rect.left;
      pointer.y = event.clientY - rect.top;
      pointer.at = performance.now();
    }
    function restart() {
      if (!paused.current) elapsed = 0;
    }
    const observer = new ResizeObserver(resize);
    observer.observe(layer);
    if (card) observer.observe(card);
    const visibility = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      sync();
    });
    visibility.observe(layer);
    resize();
    sync();
    window.addEventListener('pointermove', move, { passive: true });
    document.addEventListener('visibilitychange', sync);
    button?.addEventListener('click', restart);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      visibility.disconnect();
      window.removeEventListener('pointermove', move);
      document.removeEventListener('visibilitychange', sync);
      button?.removeEventListener('click', restart);
    };
  }, [login, ambient, enabled]);

  const flowers = <canvas className="tet-petals" ref={canvas} aria-hidden="true" />;
  if (ambient) return flowers;
  if (login)
    return (
      <>
        <div key={burst} className="tet-beam" aria-hidden="true" />
        {flowers}
      </>
    );
  return (
    <div className="tet-parade" data-paused={stopped || undefined}>
      <div className="tet-roofs" aria-hidden="true" />
      {flowers}
      <button ref={replay} className="tet-dance" type="button" aria-label="Xem lại múa lân">
        <img src="/tet-lion.webp" alt="" />
        <img src="/tet-lion.webp" alt="" />
      </button>
    </div>
  );
}
