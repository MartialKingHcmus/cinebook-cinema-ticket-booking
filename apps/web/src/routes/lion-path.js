// Adapted from the original seasonal ride. Each dancer follows the same
// track at a different distance, including through the vertical loop.
const mix = (a, b, t) => a + (b - a) * t;

function bezier(p, steps = 60) {
  const at = (t, k) => {
    const u = 1 - t;
    return (
      u * u * u * p[0][k] + 3 * u * u * t * p[1][k] + 3 * u * t * t * p[2][k] + t * t * t * p[3][k]
    );
  };
  return Array.from({ length: steps }, (_, i) => [at(i / steps, 0), at(i / steps, 1)]);
}

/** A circle entered and left at its lowest point, heading right; `shift` moves the exit along so the team clears its own tail. */
function loop(cx, cy, r, shift, steps = 120) {
  return Array.from({ length: steps }, (_, i) => {
    const k = i / steps;
    const turn = k * Math.PI * 2;
    return [cx + shift * (k * k * (3 - 2 * k) - 0.5) + r * Math.sin(turn), cy + r * Math.cos(turn)];
  });
}

/** Position and direction at a distance along the points; straight on before the start and after the end. */
function track(points) {
  const reach = [0];
  for (let i = 1; i < points.length; i++)
    reach.push(
      reach[i - 1] + Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]),
    );
  const total = reach[reach.length - 1];
  const beyond = (a, b, from, d) => {
    const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
    return [from[0] + d * Math.cos(angle), from[1] + d * Math.sin(angle), angle];
  };
  return {
    total,
    at(d) {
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

export function lionPath(width, height, size) {
  const mobile = width < 768;
  const cx = width * (mobile ? 0.51 : 0.64);
  const cy = height * 0.41;
  const radius = Math.min(width * 0.21, height * 0.24);
  const shift = radius * 0.7;
  const bottom = cy + radius;
  const landing = [width * (mobile ? 0.81 : 0.79), height - size * 0.72];
  const touchdown = [landing[0] - size, landing[1]];
  return track([
    ...bezier([
      [-size, height * 0.92],
      [width * 0.24, height * 0.93],
      [cx - radius * 1.4, bottom],
      [cx - shift / 2, bottom],
    ]),
    ...loop(cx, cy, radius, shift),
    ...bezier([
      [cx + shift / 2, bottom],
      [cx + radius * 1.35, bottom],
      [touchdown[0] - size * 0.7, touchdown[1]],
      touchdown,
    ]),
    touchdown,
    landing,
  ]);
}
