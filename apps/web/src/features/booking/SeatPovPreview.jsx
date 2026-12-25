import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Maximize2, X } from 'lucide-react';
import { Button } from '../../components/ui/button.jsx';
import { Card } from '../../components/ui/feedback.jsx';
import { formatVnd } from '../../lib/format.js';
import {
  SEAT_TYPE_LABELS,
  buildPovSceneGeometry,
  computeSeatPovMetrics,
} from './booking.helpers.js';

function PovAuditoriumSvg({
  seat,
  maxCol,
  maxRow,
  selectedSeats,
  movieTitle,
  lookOffset,
  camCol,
  camRow,
}) {
  const uid = useId().replace(/:/g, '');
  const screenGradId = `povScreenGrad-${uid}`;
  const lampGlowId = `povLampGlow-${uid}`;
  const scene = useMemo(
    () =>
      buildPovSceneGeometry({
        seat,
        maxCol,
        maxRow,
        selectedSeatCoords: selectedSeats,
        lookOffset,
        camCol,
        camRow,
      }),
    [seat, maxCol, maxRow, selectedSeats, lookOffset, camCol, camRow],
  );

  return (
    <svg viewBox={scene.viewBox} className="h-full w-full select-none" aria-hidden="true">
      <defs>
        <linearGradient id={screenGradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#0D1930" />
          <stop offset="65%" stopColor="#1B2A48" />
          <stop offset="100%" stopColor="#3B2E1B" />
        </linearGradient>
        <radialGradient id={lampGlowId} cx="50%" cy="62%" r="48%">
          <stop offset="0%" stopColor="#F5CF55" stopOpacity="0.45" />
          <stop offset="55%" stopColor="#F5CF55" stopOpacity="0.12" />
          <stop offset="100%" stopColor="#05080F" stopOpacity="0" />
        </radialGradient>
      </defs>

      {scene.roomPolys.map((p, idx) => (
        <polygon
          key={`rp-${idx}`}
          points={p.points}
          fill={p.fill}
          fillOpacity={p.fillOpacity ?? 1}
          stroke={p.stroke ?? undefined}
          strokeWidth={p.strokeWidth ?? 1}
        />
      ))}

      {scene.roomLines.map((l, idx) => (
        <line
          key={`rl-${idx}`}
          x1={l.p1[0]}
          y1={l.p1[1]}
          x2={l.p2[0]}
          y2={l.p2[1]}
          stroke={l.stroke}
          strokeWidth={l.width}
        />
      ))}

      {scene.sconces.map((s, idx) => (
        <g key={`sc-${idx}`}>
          <circle cx={s.x} cy={s.y} r="9" fill="rgba(245,207,85,0.16)" />
          <rect x={s.x - 1.5} y={s.y - 4.5} width="3" height="9" fill="#F5CF55" opacity="0.85" />
        </g>
      ))}

      {scene.screenQuad && (
        <g>
          <polygon
            points={scene.screenQuad}
            fill={`url(#${screenGradId})`}
            stroke="#F5CF55"
            strokeOpacity="0.8"
            strokeWidth="1.8"
          />
          <polygon points={scene.screenQuad} fill={`url(#${lampGlowId})`} />
          {scene.screenCenterProj && (
            <text
              x={scene.screenCenterProj[0]}
              y={scene.screenCenterProj[1] + 5}
              textAnchor="middle"
              fill="#F5F2EB"
              fillOpacity="0.86"
              fontSize="13"
              fontWeight="700"
              letterSpacing="3.5"
            >
              {(movieTitle || 'MÀN HÌNH IMAX').toUpperCase().slice(0, 26)}
            </text>
          )}
        </g>
      )}

      {scene.fgPolys.map((p, idx) => (
        <polygon
          key={`fp-${idx}`}
          points={p.points}
          fill={p.fill}
          fillOpacity={p.fillOpacity ?? 1}
          stroke={p.stroke ?? undefined}
          strokeWidth={p.strokeWidth ?? 1}
        />
      ))}

      {scene.fgLines.map((l, idx) => (
        <line
          key={`fl-${idx}`}
          x1={l.p1[0]}
          y1={l.p1[1]}
          x2={l.p2[0]}
          y2={l.p2[1]}
          stroke={l.stroke}
          strokeWidth={l.width}
        />
      ))}
    </svg>
  );
}

function resolveSeatDisplayPrice(seat) {
  if (!seat) return 0;
  if (seat.seatType === 'COUPLE' && Number.isInteger(seat.groupPriceVnd)) {
    return seat.groupPriceVnd;
  }
  if (seat.seatType === 'COUPLE') {
    return Number(seat.priceVnd ?? 0) * 2;
  }
  return Number(seat.priceVnd ?? 0);
}

export function SeatPovPreview({
  seat,
  maxCol = 10,
  maxRow = 7,
  selectedSeats = [],
  movieTitle = '',
}) {
  const [modalOpen, setModalOpen] = useState(false);
  const [lookOffset, setLookOffset] = useState({ x: 0, y: 0 });
  const triggerRef = useRef(null);
  const closeButtonRef = useRef(null);
  const metrics = computeSeatPovMetrics(seat, maxCol, maxRow);

  const safeRows = Math.max(1, maxRow);
  const safeCols = Math.max(1, maxCol);
  const targetRow = seat
    ? Math.max(0, Math.min(safeRows - 1, Number(seat.positionY ?? 3)))
    : Math.floor(safeRows / 2);
  const targetCol = seat
    ? Math.max(0, Math.min(safeCols - 1, Number(seat.positionX ?? safeCols / 2)))
    : Math.floor(safeCols / 2);

  const [animatedCam, setAnimatedCam] = useState({ col: targetCol, row: targetRow });
  const animatedCamRef = useRef({ col: targetCol, row: targetRow });

  useEffect(() => {
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (prefersReducedMotion || typeof window === 'undefined' || !window.requestAnimationFrame) {
      animatedCamRef.current = { col: targetCol, row: targetRow };
      setAnimatedCam({ col: targetCol, row: targetRow });
      return undefined;
    }

    let rafId = null;
    const tick = () => {
      const curr = animatedCamRef.current;
      const dx = targetCol - curr.col;
      const dy = targetRow - curr.row;
      if (Math.hypot(dx, dy) < 0.01) {
        animatedCamRef.current = { col: targetCol, row: targetRow };
        setAnimatedCam({ col: targetCol, row: targetRow });
        return;
      }
      const next = { col: curr.col + dx * 0.28, row: curr.row + dy * 0.28 };
      animatedCamRef.current = next;
      setAnimatedCam(next);
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [targetCol, targetRow]);

  useEffect(() => {
    setLookOffset({ x: 0, y: 0 });
  }, [seat?.seatId]);

  useEffect(() => {
    if (!modalOpen) return undefined;
    closeButtonRef.current?.focus();
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        setLookOffset({ x: 0, y: 0 });
        setModalOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [modalOpen]);

  const closeModal = () => {
    setLookOffset({ x: 0, y: 0 });
    setModalOpen(false);
    triggerRef.current?.focus();
  };

  const handleMouseMove = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const ny = ((e.clientY - rect.top) / rect.height) * 2 - 1;
    setLookOffset({ x: nx * 1.4, y: -ny * 0.7 });
  };

  const seatTypeLabel = seat ? (SEAT_TYPE_LABELS[seat.seatType] ?? seat.seatType) : '';

  return (
    <>
      <Card aria-label="Mô phỏng góc nhìn từ ghế" className="overflow-hidden p-0">
        <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
          <div className="flex min-w-0 flex-wrap items-baseline gap-2">
            <span
              data-testid="pov-seat-badge"
              className="text-xl font-extrabold tracking-tight text-primary tabular-nums"
            >
              {metrics.seatCode}
            </span>
            <span className="truncate text-xs font-medium text-muted-foreground">
              {seat
                ? `${seatTypeLabel} · ${formatVnd(resolveSeatDisplayPrice(seat))}`
                : metrics.zoneLabel}
            </span>
          </div>

          <Button
            ref={triggerRef}
            type="button"
            variant="outline"
            onClick={() => setModalOpen(true)}
            className="shrink-0 whitespace-nowrap px-3 text-xs"
          >
            <Maximize2 className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
            <span>Phóng to 3D</span>
          </Button>
        </div>

        <div
          className="relative aspect-[16/9] w-full overflow-hidden bg-cinematic-background"
          onMouseMove={handleMouseMove}
        >
          <PovAuditoriumSvg
            seat={seat}
            maxCol={maxCol}
            maxRow={maxRow}
            selectedSeats={selectedSeats}
            movieTitle={movieTitle}
            lookOffset={lookOffset}
            camCol={animatedCam.col}
            camRow={animatedCam.row}
          />
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-border bg-surface-elevated/40 px-4 py-2.5 text-xs text-muted-foreground">
          <span>{metrics.zoneLabel}</span>
          <span className="text-[11px] font-medium text-foreground/80">Minh họa phối cảnh</span>
        </div>
      </Card>

      {modalOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Phóng to góc nhìn ghế ${metrics.seatCode}`}
            className="fixed inset-0 z-50 flex items-center justify-center bg-cinematic-background/85 p-4 backdrop-blur-xs"
            onClick={(e) => {
              if (e.target === e.currentTarget) closeModal();
            }}
          >
            <Card className="w-[min(72rem,calc(100vw-2rem))] max-w-6xl overflow-hidden border-primary/50 p-0 shadow-2xl">
              <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-3.5">
                <div className="flex flex-wrap items-baseline gap-3">
                  <span className="text-2xl font-extrabold text-primary tabular-nums">
                    Ghế {metrics.seatCode}
                  </span>
                  <span className="text-sm text-muted-foreground">{metrics.zoneLabel}</span>
                </div>
                <Button
                  ref={closeButtonRef}
                  type="button"
                  variant="outline"
                  aria-label="Đóng xem trước 3D"
                  onClick={closeModal}
                  className="shrink-0 whitespace-nowrap"
                >
                  <X className="mr-1.5 h-4 w-4" aria-hidden="true" />
                  <span>Đóng</span>
                </Button>
              </div>
              <div
                className="aspect-[16/9] max-h-[78dvh] w-full overflow-hidden rounded-b-control bg-cinematic-background"
                onMouseMove={handleMouseMove}
              >
                <PovAuditoriumSvg
                  seat={seat}
                  maxCol={maxCol}
                  maxRow={maxRow}
                  selectedSeats={selectedSeats}
                  movieTitle={movieTitle}
                  lookOffset={lookOffset}
                  camCol={animatedCam.col}
                  camRow={animatedCam.row}
                />
              </div>
            </Card>
          </div>,
          document.body,
        )}
    </>
  );
}
