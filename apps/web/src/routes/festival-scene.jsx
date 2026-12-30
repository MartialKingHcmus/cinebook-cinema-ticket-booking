import { Sparkles } from 'lucide-react';
import { useContext, useEffect, useRef } from 'react';
import { TetMotionContext } from '../app/tet-motion-context.js';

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

function drawSkyLantern(ctx, lantern, now) {
  const flicker = 0.88 + 0.12 * Math.sin(now / 260 + lantern.phase * 3);
  const w = lantern.size;
  const h = w * 1.32;

  ctx.save();
  ctx.translate(lantern.x, lantern.y);
  ctx.rotate(Math.sin(now / 1500 + lantern.phase) * 0.08);
  ctx.globalAlpha = lantern.alpha;

  // Soft outer warm halo
  const halo = ctx.createRadialGradient(0, h * 0.1, w * 0.1, 0, h * 0.1, w * 1.9);
  halo.addColorStop(0, `rgba(255, 206, 112, ${0.34 * flicker})`);
  halo.addColorStop(0.5, `rgba(240, 96, 36, ${0.12 * flicker})`);
  halo.addColorStop(1, 'rgba(240, 96, 36, 0)');
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(0, h * 0.1, w * 1.9, 0, Math.PI * 2);
  ctx.fill();

  // Paper lantern dome body
  const bodyGrad = ctx.createRadialGradient(0, h * 0.2, w * 0.08, 0, -h * 0.05, h * 0.72);
  bodyGrad.addColorStop(0, '#fff7c8');
  bodyGrad.addColorStop(0.38, '#ffb74a');
  bodyGrad.addColorStop(0.78, '#df4822');
  bodyGrad.addColorStop(1, '#8c1a1d');

  ctx.fillStyle = bodyGrad;
  ctx.beginPath();
  ctx.moveTo(-w * 0.34, h * 0.48);
  ctx.bezierCurveTo(-w * 0.58, h * 0.05, -w * 0.56, -h * 0.42, 0, -h * 0.5);
  ctx.bezierCurveTo(w * 0.56, -h * 0.42, w * 0.58, h * 0.05, w * 0.34, h * 0.48);
  ctx.closePath();
  ctx.fill();

  // Subtle bottom wire rim + inner flame
  ctx.strokeStyle = 'rgba(255, 224, 150, 0.55)';
  ctx.lineWidth = 0.8;
  ctx.beginPath();
  ctx.ellipse(0, h * 0.48, w * 0.34, w * 0.1, 0, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = `rgba(255, 248, 200, ${0.9 * flicker})`;
  ctx.beginPath();
  ctx.arc(0, h * 0.34, w * 0.15, 0, Math.PI * 2);
  ctx.fill();

  ctx.restore();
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
      point(from, center - 8),
      point(edge + 4, start + 6),
      point(edge + 4, end - 6),
      point(from, center + 8),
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

export function FestivalScene({ login = false, stopped = false, burst = 0, ambient = false }) {
  const enabled = useContext(TetMotionContext);
  const canvas = useRef(null);
  const sparkButton = useRef(null);
  const paused = useRef(stopped);
  const schedule = useRef(null);
  useEffect(() => {
    paused.current = stopped;
    schedule.current?.();
  }, [stopped]);

  useEffect(() => {
    const layer = canvas.current;
    if (!layer) return;
    const ctx = layer.getContext('2d');
    if (!ctx) return;
    const host = layer.parentElement;
    const triggerBtn = sparkButton.current;
    const scope = ambient ? host.closest('.cine-app') : host;
    const mouth = scope?.querySelector('.tet-mouth');
    const card = scope?.querySelector('.login-card');
    const reduced = () => !enabled;
    host.dataset.motion = reduced() ? 'off' : 'on';

    let width = 0;
    let height = 0;
    let inBeam = null;
    let particles = [];
    let lanterns = [];
    let sparks = [];
    let frame = 0;
    let last = 0;
    let visible = true;
    const burstTimers = new Set();
    const pointer = { x: 0, y: 0, at: -Infinity, local: true };

    function spawnFireworkCluster(cx, cy, hueShift = 0) {
      const count = 26;
      const palette =
        hueShift === 0
          ? ['#fff3b0', '#ffca69', '#ff9038', '#f24329']
          : ['#ffe8a3', '#ffb94d', '#ff6d4a', '#ffd580'];
      for (let i = 0; i < count; i++) {
        const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.16;
        const speed = 52 + Math.random() * 115;
        sparks.push({
          x: cx,
          y: cy,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 22,
          life: 0,
          maxLife: 1.05 + Math.random() * 0.55,
          size: 1.8 + Math.random() * 2.2,
          color: palette[i % palette.length],
        });
      }
    }

    function createLantern(initial = false) {
      const depth = Math.random(); // 0 = far, 1 = near
      const minX = width > 768 ? width * 0.42 : width * 0.12;
      const x = minX + Math.random() * (width - minX - 24);
      const y = initial ? Math.random() * (height * 0.92) : height + 24 + Math.random() * 60;
      return {
        x,
        y,
        size: 10 + depth * 14,
        speedY: 11 + depth * 15,
        driftX: (Math.random() - 0.35) * 8,
        phase: Math.random() * Math.PI * 2,
        alpha: 0.32 + depth * 0.56,
      };
    }

    function paint(now, dt) {
      ctx.clearRect(0, 0, width, height);

      if (!ambient && !login) {
        // Hero scene: floating Hội An sky lanterns + interactive fireworks
        for (const l of lanterns) {
          if (!reduced() && !paused.current) {
            l.y -= l.speedY * dt;
            l.x += (l.driftX + Math.sin(now / 2100 + l.phase) * 7) * dt;
            if (l.y < -l.size * 2.5 || l.x < -40 || l.x > width + 40) {
              Object.assign(l, createLantern(false));
            }
          }
          drawSkyLantern(ctx, l, now);
        }

        if (sparks.length > 0) {
          const nextSparks = [];
          for (const s of sparks) {
            s.life += dt;
            if (s.life >= s.maxLife) continue;
            s.x += s.vx * dt;
            s.y += s.vy * dt;
            s.vx *= Math.exp(-1.8 * dt);
            s.vy = s.vy * Math.exp(-1.5 * dt) + 88 * dt;
            const remain = 1 - s.life / s.maxLife;
            ctx.save();
            ctx.globalAlpha = remain * remain;
            ctx.fillStyle = s.color;
            ctx.shadowColor = s.color;
            ctx.shadowBlur = 8;
            ctx.beginPath();
            ctx.arc(s.x, s.y, s.size * (0.45 + 0.55 * remain), 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
            nextSparks.push(s);
          }
          sparks = nextSparks;
        }
        return;
      }

      if (reduced()) return;
      if (!ambient) return;

      const recentlyMoved = now - pointer.at < 120;
      if (recentlyMoved && !pointer.local) {
        const rect = layer.getBoundingClientRect();
        pointer.x -= rect.left;
        pointer.y -= rect.top;
        pointer.local = true;
      }
      for (const p of particles) {
        const dx = p.x - pointer.x;
        const dy = p.y - pointer.y;
        if (recentlyMoved && dx * dx + dy * dy < 85 * 85) {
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
        ctx.globalAlpha = lit ? 0.98 : 0.34 + p.size * 0.05;
        flower(ctx, p.size, lit);
        ctx.restore();
      }
    }

    function resize() {
      const nextWidth = layer.clientWidth;
      const nextHeight = layer.clientHeight;
      const scale = Math.min(window.devicePixelRatio || 1, 2);
      if (mouth && card && (login || ambient)) {
        inBeam = measureBeam(host, layer, mouth, card);
      }
      const pixelWidth = Math.round(nextWidth * scale);
      const pixelHeight = Math.round(nextHeight * scale);
      if (
        width === nextWidth &&
        height === nextHeight &&
        layer.width === pixelWidth &&
        layer.height === pixelHeight
      )
        return;
      width = nextWidth;
      height = nextHeight;
      layer.width = pixelWidth;
      layer.height = pixelHeight;
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      if (!login && !ambient) {
        const count = width < 640 ? 8 : 15;
        lanterns = Array.from({ length: count }, () => createLantern(true));
      }
      if (ambient)
        particles = Array.from({ length: Math.min(88, Math.round(width / 15)) }, () => ({
          x: Math.random() * width,
          y: Math.random() * height,
          size: 2 + Math.random() * 4.8,
          speed: 24 + Math.random() * 42,
          phase: Math.random() * Math.PI * 2,
          vx: 0,
          vy: 0,
          glow: 0,
        }));
      paint(performance.now(), 0);
    }

    function canAnimate() {
      return (
        !document.hidden &&
        visible &&
        !reduced() &&
        !login &&
        (!paused.current || sparks.length > 0)
      );
    }

    function tick(now) {
      frame = 0;
      const dt = last ? Math.min((now - last) / 1000, 0.05) : 0;
      last = now;
      paint(now, dt);
      sync();
    }

    function sync() {
      if (canAnimate()) {
        if (!frame) frame = requestAnimationFrame(tick);
      } else {
        cancelAnimationFrame(frame);
        frame = 0;
        last = 0;
      }
    }

    function move(event) {
      if (!canAnimate()) return;
      pointer.x = event.clientX;
      pointer.y = event.clientY;
      pointer.at = performance.now();
      pointer.local = false;
    }

    function launchCelebration() {
      if (reduced()) return;
      spawnFireworkCluster(width * 0.72, height * 0.34, 0);
      sync();
      for (const [delay, x, y] of [
        [220, 0.58, 0.3],
        [420, 0.82, 0.44],
      ]) {
        const timer = window.setTimeout(() => {
          burstTimers.delete(timer);
          spawnFireworkCluster(width * x, height * y, 1);
          sync();
        }, delay);
        burstTimers.add(timer);
      }
    }

    const observer = new ResizeObserver(resize);
    observer.observe(layer);
    if (card) observer.observe(card);
    const visibility = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      sync();
    });
    visibility.observe(layer);
    // ResizeObserver supplies the initial dimensions after layout.
    schedule.current = sync;
    if (ambient && enabled) window.addEventListener('pointermove', move, { passive: true });
    document.addEventListener('visibilitychange', sync);
    triggerBtn?.addEventListener('click', launchCelebration);
    return () => {
      schedule.current = null;
      cancelAnimationFrame(frame);
      for (const timer of burstTimers) window.clearTimeout(timer);
      observer.disconnect();
      visibility.disconnect();
      window.removeEventListener('pointermove', move);
      document.removeEventListener('visibilitychange', sync);
      triggerBtn?.removeEventListener('click', launchCelebration);
    };
  }, [login, ambient, enabled]);

  const canvasEl = <canvas className="tet-petals" ref={canvas} aria-hidden="true" />;
  if (ambient) return canvasEl;
  if (login) {
    return (
      <>
        <div key={burst} className="tet-beam" aria-hidden="true" />
        {canvasEl}
      </>
    );
  }
  return (
    <div className="tet-parade" data-paused={stopped || undefined}>
      <div className="tet-roofs" aria-hidden="true" />
      {canvasEl}
      {enabled && (
        <button
          ref={sparkButton}
          className="tet-spark-trigger"
          type="button"
          title="Bắn pháo hoa chúc xuân"
        >
          <Sparkles className="h-4 w-4" aria-hidden="true" />
          <span>Pháo hoa xuân</span>
        </button>
      )}
    </div>
  );
}
