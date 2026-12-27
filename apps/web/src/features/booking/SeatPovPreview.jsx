import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Maximize2 } from 'lucide-react';
import { Button } from '../../components/ui/button.jsx';
import { Card } from '../../components/ui/feedback.jsx';
import { Dialog } from '../../components/ui/overlay.jsx';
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
  seats,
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
        seats,
        selectedSeatCoords: selectedSeats,
        lookOffset,
        camCol,
        camRow,
      }),
    [seat, maxCol, maxRow, seats, selectedSeats, lookOffset, camCol, camRow],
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
              {(movieTitle || 'MÀN HÌNH CHIẾU').toUpperCase().slice(0, 26)}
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

const MAX_LOOK_X = 1.4;
const MAX_LOOK_Y = 0.7;
const KEY_PAN_STEP = 0.25;

function clampLookOffset(nextX, nextY) {
  return {
    x: Number(Math.max(-MAX_LOOK_X, Math.min(MAX_LOOK_X, nextX)).toFixed(2)),
    y: Number(Math.max(-MAX_LOOK_Y, Math.min(MAX_LOOK_Y, nextY)).toFixed(2)),
  };
}

export function SeatPovPreview({
  seat,
  maxCol = 10,
  maxRow = 7,
  seats = [],
  selectedSeats = [],
  movieTitle = '',
}) {
  const [modalOpen, setModalOpen] = useState(false);
  const [lookOffset, setLookOffset] = useState({ x: 0, y: 0 });
  const triggerRef = useRef(null);
  const metrics = computeSeatPovMetrics(seat, maxCol, maxRow, seats);

  const bounds = useMemo(() => {
    if (Array.isArray(seats) && seats.length > 0) {
      const xs = seats.map((s) => Number(s.positionX ?? s.seatNumber ?? 0)).filter(Number.isFinite);
      const ys = seats.map((s) => Number(s.positionY ?? 0)).filter(Number.isFinite);
      return {
        minX: xs.length > 0 ? Math.min(...xs) : 0,
        maxX: xs.length > 0 ? Math.max(...xs) : Math.max(0, maxCol - 1),
        minY: ys.length > 0 ? Math.min(...ys) : 0,
        maxY: ys.length > 0 ? Math.max(...ys) : Math.max(0, maxRow - 1),
      };
    }
    return {
      minX: 0,
      maxX: Math.max(0, maxCol - 1),
      minY: 0,
      maxY: Math.max(0, maxRow - 1),
    };
  }, [seats, maxCol, maxRow]);

  const targetRow = seat
    ? Math.max(bounds.minY, Math.min(bounds.maxY, Number(seat.positionY ?? bounds.minY)))
    : (bounds.minY + bounds.maxY) / 2;
  const targetCol = seat
    ? Math.max(bounds.minX, Math.min(bounds.maxX, Number(seat.positionX ?? bounds.minX)))
    : (bounds.minX + bounds.maxX) / 2;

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

  const closeModal = () => {
    setLookOffset({ x: 0, y: 0 });
    setModalOpen(false);
  };

  const handleMouseMove = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const ny = ((e.clientY - rect.top) / rect.height) * 2 - 1;
    setLookOffset(clampLookOffset(nx * MAX_LOOK_X, -ny * MAX_LOOK_Y));
  };

  const handleViewportKeyDown = (e) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setLookOffset((prev) => clampLookOffset(prev.x - KEY_PAN_STEP, prev.y));
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      setLookOffset((prev) => clampLookOffset(prev.x + KEY_PAN_STEP, prev.y));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setLookOffset((prev) => clampLookOffset(prev.x, prev.y + KEY_PAN_STEP));
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setLookOffset((prev) => clampLookOffset(prev.x, prev.y - KEY_PAN_STEP));
    } else if (e.key === 'Home' || e.key === '0') {
      e.preventDefault();
      setLookOffset({ x: 0, y: 0 });
    }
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
                ? `${seatTypeLabel} · ${formatVnd(resolveSeatDisplayPrice(seat))}${seat.seatType === 'COUPLE' ? ' / cặp' : ''}`
                : metrics.zoneLabel}
            </span>
          </div>

          <Button
            ref={triggerRef}
            type="button"
            variant="outline"
            aria-label="Phóng to mô phỏng góc nhìn từ ghế"
            onClick={() => setModalOpen(true)}
            className="shrink-0 whitespace-nowrap px-3 text-xs"
          >
            <Maximize2 className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
            <span>Phóng to góc nhìn</span>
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
            seats={seats}
            selectedSeats={selectedSeats}
            movieTitle={movieTitle}
            lookOffset={lookOffset}
            camCol={animatedCam.col}
            camRow={animatedCam.row}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-border bg-surface-elevated/40 px-4 py-2.5 text-xs text-muted-foreground">
          <span>
            {seat
              ? `${metrics.depthLabel} · ${metrics.positionLabel} · ${metrics.zoneLabel}`
              : metrics.zoneLabel}
          </span>
          <span className="text-[11px] font-medium text-foreground/80">
            Mô phỏng phối cảnh theo sơ đồ ghế (không phải ảnh thực tế)
          </span>
        </div>
      </Card>

      <Dialog
        open={modalOpen}
        onClose={closeModal}
        title={`Ghế ${metrics.seatCode} — ${metrics.zoneLabel}`}
        returnFocusRef={triggerRef}
      >
        <div className="space-y-3">
          <div
            role="region"
            aria-label={`Khung mô phỏng góc nhìn từ ghế ${metrics.seatCode}`}
            tabIndex={0}
            data-testid="pov-modal-viewport"
            data-look-x={lookOffset.x}
            data-look-y={lookOffset.y}
            className="aspect-[16/9] max-h-[70dvh] w-full overflow-hidden rounded-control bg-cinematic-background focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
            onMouseMove={handleMouseMove}
            onKeyDown={handleViewportKeyDown}
          >
            <PovAuditoriumSvg
              seat={seat}
              maxCol={maxCol}
              maxRow={maxRow}
              seats={seats}
              selectedSeats={selectedSeats}
              movieTitle={movieTitle}
              lookOffset={lookOffset}
              camCol={animatedCam.col}
              camRow={animatedCam.row}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            Dùng phím mũi tên để nghiêng góc nhìn, nhấn Home hoặc 0 để đưa về chính diện, Escape để
            đóng. Đây là mô phỏng phối cảnh từ tọa độ sơ đồ ghế, không phải ảnh chụp thực tế.
          </p>
        </div>
      </Dialog>
    </>
  );
}
