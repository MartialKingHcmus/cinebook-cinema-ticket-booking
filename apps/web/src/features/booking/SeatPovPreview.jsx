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

const POV_BASE_W = 640;
const POV_BASE_H = 360;

// Computes CSS matrix3d mapping source rectangle (0,0)-(srcW,srcH) onto dst quad [tl,tr,br,bl].
function computeQuadMatrix3d(srcW, srcH, dstPts) {
  if (!Array.isArray(dstPts) || dstPts.length !== 4) return null;
  const srcPts = [
    [0, 0],
    [srcW, 0],
    [srcW, srcH],
    [0, srcH],
  ];

  const A = [];
  const b = [];
  for (let i = 0; i < 4; i += 1) {
    const [sx, sy] = srcPts[i];
    const [dx, dy] = dstPts[i];
    if (![sx, sy, dx, dy].every(Number.isFinite)) return null;
    A.push([sx, sy, 1, 0, 0, 0, -dx * sx, -dx * sy]);
    b.push(dx);
    A.push([0, 0, 0, sx, sy, 1, -dy * sx, -dy * sy]);
    b.push(dy);
  }

  // Gaussian elimination with partial pivoting on 8x8 linear system
  const n = 8;
  for (let col = 0; col < n; col += 1) {
    let pivotRow = col;
    for (let row = col + 1; row < n; row += 1) {
      if (Math.abs(A[row][col]) > Math.abs(A[pivotRow][col])) {
        pivotRow = row;
      }
    }
    if (Math.abs(A[pivotRow][col]) < 1e-10) return null;
    if (pivotRow !== col) {
      [A[col], A[pivotRow]] = [A[pivotRow], A[col]];
      [b[col], b[pivotRow]] = [b[pivotRow], b[col]];
    }
    const pivot = A[col][col];
    for (let row = col + 1; row < n; row += 1) {
      const factor = A[row][col] / pivot;
      for (let j = col; j < n; j += 1) {
        A[row][j] -= factor * A[col][j];
      }
      b[row] -= factor * b[col];
    }
  }

  const h = new Array(n).fill(0);
  for (let row = n - 1; row >= 0; row -= 1) {
    let sum = b[row];
    for (let j = row + 1; j < n; j += 1) {
      sum -= A[row][j] * h[j];
    }
    h[row] = sum / A[row][row];
  }
  if (!h.every(Number.isFinite)) return null;

  const [h11, h12, h13, h21, h22, h23, h31, h32] = h;
  const values = [h11, h21, 0, h31, h12, h22, 0, h32, 0, 0, 1, 0, h13, h23, 0, 1];
  return `matrix3d(${values.map((v) => v.toFixed(6)).join(',')})`;
}

function PovAuditoriumSvg({
  seat,
  maxCol,
  maxRow,
  seats,
  selectedSeats,
  movieTitle,
  movieImageUrl = null,
  lookOffset,
  camCol,
  camRow,
}) {
  const uid = useId().replace(/:/g, '');
  const screenGradId = `povScreenGrad-${uid}`;
  const lampGlowId = `povLampGlow-${uid}`;
  const wrapRef = useRef(null);
  const [viewportSize, setViewportSize] = useState({ width: POV_BASE_W, height: POV_BASE_H });
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [movieImageUrl]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof window === 'undefined') return undefined;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setViewportSize({ width: rect.width, height: rect.height });
      }
    };
    updateSize();
    if (typeof window.ResizeObserver !== 'function') {
      window.addEventListener('resize', updateSize);
      return () => window.removeEventListener('resize', updateSize);
    }
    const observer = new window.ResizeObserver(updateSize);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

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

  const screenMatrix3d = useMemo(() => {
    if (!movieImageUrl || imgFailed || !scene.screenCorners) return null;
    // Match the SVG viewBox's centered, uniform meet transform.
    const scale = Math.min(viewportSize.width / POV_BASE_W, viewportSize.height / POV_BASE_H);
    const offsetX = (viewportSize.width - POV_BASE_W * scale) / 2;
    const offsetY = (viewportSize.height - POV_BASE_H * scale) / 2;
    const scaledCorners = scene.screenCorners.map(([x, y]) => [
      x * scale + offsetX,
      y * scale + offsetY,
    ]);
    return computeQuadMatrix3d(POV_BASE_W, POV_BASE_H, scaledCorners);
  }, [movieImageUrl, imgFailed, scene.screenCorners, viewportSize.height, viewportSize.width]);

  const showProjectedImage = Boolean(movieImageUrl && !imgFailed && screenMatrix3d);

  return (
    <div ref={wrapRef} className="relative h-full w-full overflow-hidden">
      {/* Layer 1: Auditorium room walls, ceiling, sconces & fallback screen */}
      <svg
        viewBox={scene.viewBox}
        className="absolute inset-0 h-full w-full select-none"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={screenGradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#1b0e15" />
            <stop offset="65%" stopColor="#2f1722" />
            <stop offset="100%" stopColor="#462d1b" />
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

        {scene.screenQuad && !showProjectedImage && (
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
      </svg>

      {/* Layer 2: Movie artwork warped via projective homography onto the 3D cinema screen */}
      {showProjectedImage && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute left-0 top-0 overflow-hidden"
          style={{
            width: `${POV_BASE_W}px`,
            height: `${POV_BASE_H}px`,
            transformOrigin: '0 0',
            transform: screenMatrix3d,
          }}
        >
          <img
            data-testid="pov-screen-movie-image"
            src={movieImageUrl}
            alt=""
            aria-hidden="true"
            onError={() => setImgFailed(true)}
            className="h-full w-full object-cover brightness-[0.95] contrast-[1.06]"
          />
          <div
            className="absolute inset-0"
            style={{
              background:
                'radial-gradient(ellipse at 50% 45%, rgba(255,244,214,0.06) 0%, rgba(12,6,10,0.42) 100%)',
            }}
          />
        </div>
      )}

      {/* Layer 3: Golden screen bezel & foreground seat rows overlapping the lower screen edge */}
      <svg
        viewBox={scene.viewBox}
        className="pointer-events-none absolute inset-0 h-full w-full select-none"
        aria-hidden="true"
      >
        {scene.screenQuad && showProjectedImage && (
          <polygon
            points={scene.screenQuad}
            fill="none"
            stroke="#eac46e"
            strokeOpacity="0.88"
            strokeWidth="2.2"
          />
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
    </div>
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
  movieImageUrl = null,
  isLockedToSelection = false,
  onSelectSeat = null,
}) {
  const [modalOpen, setModalOpen] = useState(false);
  const [lookOffset, setLookOffset] = useState({ x: 0, y: 0 });
  const triggerRef = useRef(null);
  const dragRef = useRef(null);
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
    dragRef.current = null;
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

  const startTouchPan = (event) => {
    if (event.pointerType === 'mouse' || !event.isPrimary) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
  };

  const moveTouchPan = (event) => {
    const drag = dragRef.current;
    if (drag?.id !== event.pointerId) return;
    const { width, height } = event.currentTarget.getBoundingClientRect();
    if (!width || !height) return;
    const dx = (2 * MAX_LOOK_X * (event.clientX - drag.x)) / width;
    const dy = (-2 * MAX_LOOK_Y * (event.clientY - drag.y)) / height;
    dragRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
    setLookOffset((previous) => clampLookOffset(previous.x + dx, previous.y + dy));
  };

  const endTouchPan = (event) => {
    if (dragRef.current?.id === event.pointerId) dragRef.current = null;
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
            {isLockedToSelection && seat ? (
              <span
                data-testid="pov-lock-badge"
                className="rounded-full border border-primary/40 bg-primary/10 px-2 py-0.5 text-[10px] font-bold text-primary"
              >
                Đang ghim
              </span>
            ) : null}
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
          onPointerMove={(event) => {
            if (event.pointerType === 'mouse') handleMouseMove(event);
          }}
        >
          <PovAuditoriumSvg
            seat={seat}
            maxCol={maxCol}
            maxRow={maxRow}
            seats={seats}
            selectedSeats={selectedSeats}
            movieTitle={movieTitle}
            movieImageUrl={movieImageUrl}
            lookOffset={lookOffset}
            camCol={animatedCam.col}
            camRow={animatedCam.row}
          />
        </div>

        <div className="border-t border-border bg-surface-elevated/40 px-4 py-2.5 text-center text-[11px] font-medium text-muted-foreground">
          Mô phỏng phối cảnh theo sơ đồ ghế (không phải ảnh thực tế)
        </div>
      </Card>

      <Dialog
        wide
        open={modalOpen}
        onClose={closeModal}
        title={`Ghế ${metrics.seatCode} — ${metrics.zoneLabel}`}
        returnFocusRef={triggerRef}
        className="tv4-pov-dialog"
        contentClassName="tv4-pov-dialog-body"
        footer={
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            {selectedSeats.length > 1 && typeof onSelectSeat === 'function' ? (
              <div className="flex flex-wrap items-center gap-1.5">
                {selectedSeats.map((item) => {
                  const isActive = seat?.seatId === item.seatId;
                  return (
                    <button
                      key={item.seatId}
                      type="button"
                      aria-pressed={isActive}
                      onClick={() => onSelectSeat(item.seatId)}
                      className={`rounded-full border px-2.5 py-1 text-xs font-bold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus ${
                        isActive
                          ? 'border-primary bg-primary/20 text-primary ring-1 ring-primary'
                          : 'border-border bg-surface-elevated text-foreground hover:border-border-interactive'
                      }`}
                    >
                      {item.seatCode}
                    </button>
                  );
                })}
              </div>
            ) : (
              <span />
            )}
            <Button type="button" variant="outline" onClick={() => setLookOffset({ x: 0, y: 0 })}>
              Đặt lại góc nhìn
            </Button>
          </div>
        }
      >
        <div
          role="region"
          aria-label={`Khung mô phỏng góc nhìn từ ghế ${metrics.seatCode}`}
          tabIndex={0}
          data-testid="pov-modal-viewport"
          data-look-x={lookOffset.x}
          data-look-y={lookOffset.y}
          className="tv4-pov-dialog-viewport aspect-video w-full touch-none overflow-hidden rounded-control bg-cinematic-background focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
          onPointerDown={startTouchPan}
          onPointerMove={(event) => {
            if (event.pointerType === 'mouse') handleMouseMove(event);
            else moveTouchPan(event);
          }}
          onPointerUp={endTouchPan}
          onPointerCancel={endTouchPan}
          onLostPointerCapture={endTouchPan}
          onKeyDown={handleViewportKeyDown}
        >
          {modalOpen && (
            <PovAuditoriumSvg
              seat={seat}
              maxCol={maxCol}
              maxRow={maxRow}
              seats={seats}
              selectedSeats={selectedSeats}
              movieTitle={movieTitle}
              movieImageUrl={movieImageUrl}
              lookOffset={lookOffset}
              camCol={animatedCam.col}
              camRow={animatedCam.row}
            />
          )}
        </div>
      </Dialog>
    </>
  );
}
