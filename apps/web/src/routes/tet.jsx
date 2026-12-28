import { useRef, useState } from 'react';
import { isCinemaSeason } from '../app/cinema-season.js';
import { FestivalScene } from './festival-scene.jsx';

export function SeasonalHero({ stopped }) {
  return <FestivalScene stopped={stopped} />;
}

function LuckyEnvelope({ onPull, pulled }) {
  const start = useRef(null);
  const [offset, setOffset] = useState(0);
  function reset() {
    start.current = null;
    setOffset(0);
  }
  return (
    <button
      type="button"
      className="tet-envelope"
      aria-label="Kéo bao lì xì để xem pháo hoa"
      style={{ '--pull': offset + 'px' }}
      onPointerDown={(event) => {
        start.current = event.clientY;
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (start.current !== null)
          setOffset(Math.min(48, Math.max(0, event.clientY - start.current)));
      }}
      onPointerCancel={reset}
      onPointerUp={reset}
      onClick={onPull}
    >
      <span aria-hidden="true">✿</span>
      {!pulled && <em className="tet-envelope-hint">Kéo lì xì</em>}
    </button>
  );
}

export function LoginScene({ children }) {
  const [burst, setBurst] = useState(0);
  if (!isCinemaSeason()) return <div className="mx-auto max-w-lg py-12">{children}</div>;
  return (
    <div className="tet-night">
      <FestivalScene login burst={burst} />
      {burst > 0 && (
        <div key={burst} className="tet-fireworks" aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
      )}
      <div className="tet-fish">
        <div className="tet-carp">
          <img src="/tet-carp.webp" alt="" width="1080" height="540" />
          <span className="tet-mouth" aria-hidden="true" />
        </div>
        <LuckyEnvelope pulled={burst > 0} onPull={() => setBurst((value) => value + 1)} />
      </div>
      <div className="login-card rounded-2xl p-6 sm:p-8">{children}</div>
    </div>
  );
}
