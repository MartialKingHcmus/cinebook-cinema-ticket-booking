const LANTERN_SPEC = [
  { id: 'l1', shape: 'round', cord: 10, scale: 0.96, dur: 4.1, deg: 4.5, delay: -0.6, glow: 3.2 },
  {
    id: 'l2',
    shape: 'teardrop',
    cord: 18,
    scale: 0.84,
    dur: 4.8,
    deg: 5.2,
    delay: -2.1,
    glow: 3.9,
  },
  {
    id: 'l3',
    shape: 'hexagonal',
    cord: 12,
    scale: 0.94,
    dur: 3.7,
    deg: 3.8,
    delay: -1.3,
    glow: 3.5,
  },
  {
    id: 'l4',
    shape: 'cylinder',
    cord: 20,
    scale: 0.86,
    dur: 5.1,
    deg: 5.0,
    delay: -3.4,
    glow: 4.2,
  },
  { id: 'l5', shape: 'round', cord: 11, scale: 0.9, dur: 4.4, deg: 4.2, delay: -0.9, glow: 3.1 },
  {
    id: 'l6',
    shape: 'hexagonal',
    cord: 16,
    scale: 0.82,
    dur: 4.9,
    deg: 4.8,
    delay: -2.7,
    glow: 3.8,
  },
  {
    id: 'l7',
    shape: 'teardrop',
    cord: 11,
    scale: 0.92,
    dur: 3.9,
    deg: 4.4,
    delay: -1.7,
    glow: 3.3,
  },
  { id: 'l8', shape: 'round', cord: 19, scale: 0.86, dur: 4.6, deg: 5.1, delay: -3.1, glow: 4.0 },
  { id: 'l9', shape: 'cylinder', cord: 12, scale: 0.9, dur: 4.2, deg: 4.0, delay: -0.4, glow: 3.6 },
  {
    id: 'l10',
    shape: 'hexagonal',
    cord: 17,
    scale: 0.88,
    dur: 5.0,
    deg: 4.7,
    delay: -2.5,
    glow: 3.7,
  },
  {
    id: 'l11',
    shape: 'teardrop',
    cord: 10,
    scale: 0.94,
    dur: 3.8,
    deg: 4.3,
    delay: -1.5,
    glow: 3.4,
  },
];

const BURST_RAYS = Array.from({ length: 16 }, (_, index) => index * 22.5);

function Cloud({ mirrored = false }) {
  return (
    <svg
      className={mirrored ? 'tet-header-cloud is-mirrored' : 'tet-header-cloud'}
      viewBox="0 0 180 48"
      fill="none"
    >
      <path d="M4 37h62c10 0 13-13 5-16-6-3-12 2-9 7 1 2 4 3 6 2M60 31H37c-11 0-12-13-2-14h12C53 3 75 2 85 17c10-9 27-2 27 11h43M79 37h50M75 44h23M130 20h38M143 28h32" />
    </svg>
  );
}

function Firework({ small = false }) {
  return (
    <svg
      className={small ? 'tet-header-burst is-small' : 'tet-header-burst'}
      viewBox="0 0 48 48"
      fill="none"
    >
      {BURST_RAYS.map((angle, index) => (
        <g key={angle} transform={'rotate(' + angle + ' 24 24)'}>
          <path d={index % 2 === 0 ? 'M24 8v11' : 'M24 11v8'} />
          <circle cx="24" cy="3.5" r={index % 2 === 0 ? 0.95 : 0.65} />
        </g>
      ))}
      <circle cx="24" cy="24" r="1.1" />
    </svg>
  );
}

export function TetHeaderAccent({ kind }) {
  return (
    <span className="tet-header-accent" data-kind={kind} aria-hidden="true">
      {kind === 'cloud' ? <Cloud /> : <Firework />}
    </span>
  );
}

function LanternSvg({ shape, id }) {
  const gradId = `lg-${id}`;
  const coreId = `lc-${id}`;

  if (shape === 'hexagonal') {
    return (
      <svg viewBox="0 0 36 58" className="tet-lantern-svg" aria-hidden="true">
        <defs>
          <radialGradient id={gradId} cx="50%" cy="46%" r="54%">
            <stop offset="0%" stopColor="#fff4b8" />
            <stop offset="48%" stopColor="#ff9f38" />
            <stop offset="100%" stopColor="#a81920" />
          </radialGradient>
        </defs>
        {/* Top cap */}
        <path d="M12 6 L24 6 L27 10 L9 10 Z" fill="#e5ab48" />
        {/* Hexagonal palace body */}
        <polygon
          points="9,10 27,10 31,22 27,34 9,34 5,22"
          fill={`url(#${gradId})`}
          stroke="#f3be61"
          strokeWidth="1.2"
        />
        {/* Inner palace ribs */}
        <line
          x1="14"
          y1="10"
          x2="12"
          y2="22"
          stroke="#9e1918"
          strokeOpacity="0.55"
          strokeWidth="1"
        />
        <line
          x1="12"
          y1="22"
          x2="14"
          y2="34"
          stroke="#9e1918"
          strokeOpacity="0.55"
          strokeWidth="1"
        />
        <line
          x1="22"
          y1="10"
          x2="24"
          y2="22"
          stroke="#9e1918"
          strokeOpacity="0.55"
          strokeWidth="1"
        />
        <line
          x1="24"
          y1="22"
          x2="22"
          y2="34"
          stroke="#9e1918"
          strokeOpacity="0.55"
          strokeWidth="1"
        />
        {/* Warm core glow */}
        <ellipse
          cx="18"
          cy="22"
          rx="5.5"
          ry="7"
          fill="#fff5be"
          className="tet-lantern-core"
          opacity="0.72"
        />
        {/* Bottom cap */}
        <path d="M10 34 L26 34 L23 38 L13 38 Z" fill="#e5ab48" />
        {/* Swinging tassel */}
        <g className="tet-tassel">
          <circle cx="18" cy="40.5" r="2.2" fill="#f5c663" />
          <path
            d="M18 42.5 L15.5 55 M18 42.5 L18 56.5 M18 42.5 L20.5 55"
            stroke="#d93226"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </g>
      </svg>
    );
  }

  if (shape === 'teardrop') {
    return (
      <svg viewBox="0 0 34 58" className="tet-lantern-svg" aria-hidden="true">
        <defs>
          <radialGradient id={gradId} cx="50%" cy="55%" r="52%">
            <stop offset="0%" stopColor="#ffe799" />
            <stop offset="46%" stopColor="#f05a28" />
            <stop offset="100%" stopColor="#94121b" />
          </radialGradient>
        </defs>
        <rect x="13" y="5" width="8" height="3.5" rx="1.2" fill="#e5ab48" />
        {/* Teardrop / Hội An garlic silhouette */}
        <path
          d="M17 8 C23 12 29 20 27.5 28.5 C26.2 35 22 37.5 17 37.5 C12 37.5 7.8 35 6.5 28.5 C5 20 11 12 17 8 Z"
          fill={`url(#${gradId})`}
          stroke="#f0b654"
          strokeOpacity="0.65"
          strokeWidth="0.9"
        />
        <path
          d="M17 8.5 C13.5 16 12.5 28 14.5 37"
          fill="none"
          stroke="#8c1218"
          strokeOpacity="0.45"
          strokeWidth="0.9"
        />
        <path
          d="M17 8.5 C20.5 16 21.5 28 19.5 37"
          fill="none"
          stroke="#8c1218"
          strokeOpacity="0.45"
          strokeWidth="0.9"
        />
        <ellipse
          cx="17"
          cy="25"
          rx="4.8"
          ry="6"
          fill="#fff1b0"
          className="tet-lantern-core"
          opacity="0.68"
        />
        <rect x="12.5" y="37" width="9" height="3" rx="1.2" fill="#e5ab48" />
        <g className="tet-tassel">
          <circle cx="17" cy="42.5" r="2" fill="#f5c663" />
          <path
            d="M17 44.5 L15 55.5 M17 44.5 L17 57 M17 44.5 L19 55.5"
            stroke="#e43e29"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
        </g>
      </svg>
    );
  }

  if (shape === 'cylinder') {
    return (
      <svg viewBox="0 0 32 60" className="tet-lantern-svg" aria-hidden="true">
        <defs>
          <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#94121b" />
            <stop offset="32%" stopColor="#df2d1e" />
            <stop offset="52%" stopColor="#ffae4a" />
            <stop offset="72%" stopColor="#df2d1e" />
            <stop offset="100%" stopColor="#8e1019" />
          </linearGradient>
        </defs>
        <rect x="10" y="5" width="12" height="3.5" rx="1.5" fill="#e5ab48" />
        <rect
          x="8.5"
          y="8.5"
          width="15"
          height="29"
          rx="5"
          fill={`url(#${gradId})`}
          stroke="#f1bc5c"
          strokeOpacity="0.6"
          strokeWidth="0.9"
        />
        <line
          x1="8.5"
          y1="14"
          x2="23.5"
          y2="14"
          stroke="#f5c663"
          strokeOpacity="0.65"
          strokeWidth="1"
        />
        <line
          x1="8.5"
          y1="32"
          x2="23.5"
          y2="32"
          stroke="#f5c663"
          strokeOpacity="0.65"
          strokeWidth="1"
        />
        <rect
          x="13"
          y="16"
          width="6"
          height="14"
          rx="3"
          fill="#fff3b8"
          className="tet-lantern-core"
          opacity="0.58"
        />
        <rect x="10" y="37.5" width="12" height="3.2" rx="1.4" fill="#e5ab48" />
        <g className="tet-tassel">
          <circle cx="16" cy="43" r="2" fill="#f5c663" />
          <path
            d="M16 45 L14 57 M16 45 L16 58.5 M16 45 L18 57"
            stroke="#d93226"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
        </g>
      </svg>
    );
  }

  // Default: classic Hội An ribbed round silk lantern
  return (
    <svg viewBox="0 0 38 56" className="tet-lantern-svg" aria-hidden="true">
      <defs>
        <radialGradient id={gradId} cx="50%" cy="48%" r="52%">
          <stop offset="0%" stopColor="#fff0a6" />
          <stop offset="45%" stopColor="#f03c1f" />
          <stop offset="100%" stopColor="#8c0f19" />
        </radialGradient>
        <radialGradient id={coreId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#fff8cc" stopOpacity="0.9" />
          <stop offset="100%" stopColor="#ffaa38" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect x="13" y="6" width="12" height="3.5" rx="1.4" fill="#e5ab48" />
      <ellipse
        cx="19"
        cy="21.5"
        rx="14.5"
        ry="12.5"
        fill={`url(#${gradId})`}
        stroke="#f3be61"
        strokeOpacity="0.6"
        strokeWidth="0.9"
      />
      {/* Curved silk ribs */}
      <ellipse
        cx="19"
        cy="21.5"
        rx="9.5"
        ry="12.3"
        fill="none"
        stroke="#8e1116"
        strokeOpacity="0.45"
        strokeWidth="0.9"
      />
      <ellipse
        cx="19"
        cy="21.5"
        rx="4.5"
        ry="12.3"
        fill="none"
        stroke="#8e1116"
        strokeOpacity="0.45"
        strokeWidth="0.9"
      />
      {/* Candlelight core */}
      <circle cx="19" cy="21.5" r="7.5" fill={`url(#${coreId})`} className="tet-lantern-core" />
      {/* Tiny gold blossom medallion */}
      <circle cx="19" cy="21.5" r="2.2" fill="#ffe28a" opacity="0.9" />
      <rect x="13" y="33.5" width="12" height="3.2" rx="1.4" fill="#e5ab48" />
      <g className="tet-tassel">
        <circle cx="19" cy="39" r="2.1" fill="#f5c663" />
        <path
          d="M19 41 L16.5 52.5 M19 41 L19 54 M19 41 L21.5 52.5"
          stroke="#df3224"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </g>
    </svg>
  );
}

export function TetLanternGarland() {
  return (
    <div className="tet-lanterns" aria-hidden="true">
      <svg
        className="tet-garland-wire"
        viewBox="0 0 1200 22"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <path
          d="M0,4 Q150,18 300,6 T600,7 T900,6 T1200,4"
          fill="none"
          stroke="url(#garlandGold)"
          strokeWidth="1.5"
        />
        <defs>
          <linearGradient id="garlandGold" x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#d99a3a" stopOpacity="0.25" />
            <stop offset="25%" stopColor="#ffcf70" stopOpacity="0.7" />
            <stop offset="50%" stopColor="#f2b249" stopOpacity="0.55" />
            <stop offset="75%" stopColor="#ffcf70" stopOpacity="0.7" />
            <stop offset="100%" stopColor="#d99a3a" stopOpacity="0.25" />
          </linearGradient>
        </defs>
      </svg>

      {LANTERN_SPEC.map((item) => (
        <span
          key={item.id}
          className={`tet-lantern tet-lantern-${item.shape}`}
          style={{
            '--cord': `${item.cord}px`,
            '--scale': item.scale,
            '--sway-dur': `${item.dur}s`,
            '--sway-deg': `${item.deg}deg`,
            '--sway-delay': `${item.delay}s`,
            '--glow-dur': `${item.glow}s`,
          }}
        >
          <span className="tet-lantern-cord" />
          <LanternSvg shape={item.shape} id={item.id} />
        </span>
      ))}
      <div className="tet-header-ornaments">
        <span className="tet-header-cloud-slot" data-side="left">
          <Cloud />
        </span>
        <span className="tet-header-cloud-slot" data-side="right">
          <Cloud mirrored />
        </span>
        <span className="tet-header-fireworks" data-side="left">
          <Firework small />
          <Firework />
        </span>
        <span className="tet-header-fireworks" data-side="right">
          <Firework />
          <Firework small />
        </span>
      </div>
    </div>
  );
}
