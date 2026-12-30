import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Armchair,
  CalendarClock,
  Check,
  Clock3,
  Diamond,
  Lock,
  MapPin,
  RefreshCw,
  X,
} from 'lucide-react';
import { useAuth } from '../../app/auth-context.js';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { Button } from '../../components/ui/button.jsx';
import { Badge, Card } from '../../components/ui/feedback.jsx';
import { SeatGlyph } from '../../components/ui/seat-glyph.jsx';
import { SeatIndicator } from '../../components/ui/seat-indicator.jsx';
import { formatVietnamClock, formatVietnamDate, formatVnd } from '../../lib/format.js';
import { cn } from '../../lib/utils.js';
import { movieBackdrop } from '../movies/movie-presentation.js';
import { fetchPublicMovies, movieQueryKeys } from '../movies/movies.api.js';
import {
  bookingQueryKeys,
  createIdempotencyKey,
  createSeatHold,
  fetchShowtimeSeats,
  releaseSeatHold,
} from './booking.api.js';
import {
  MAX_SELECTED_SEATS,
  SEAT_MAP_POLL_INTERVAL_MS,
  SEAT_STATUS_LABELS,
  SEAT_TYPE_LABELS,
  computeSeatSubtotal,
  formatCountdown,
  getBookingErrorMessage,
  groupSeatsByRow,
  isSeatSelectable,
  isValidUuid,
  reconcileSelectedSeatIds,
  toggleSeatSelection,
} from './booking.helpers.js';
import { SeatPovPreview } from './SeatPovPreview.jsx';
import { useBooking } from './booking-context.js';
import { isSeatAvailabilityWsEnabled, useSeatAvailabilitySocket } from './seat-availability-ws.js';
import './seat-map-theme.css';

function groupRowSeatUnits(rowSeats = []) {
  const units = [];
  let idx = 0;
  while (idx < rowSeats.length) {
    const seat = rowSeats[idx];
    const next = rowSeats[idx + 1];
    if (
      seat.seatType === 'COUPLE' &&
      seat.seatGroupId &&
      next?.seatType === 'COUPLE' &&
      next.seatGroupId === seat.seatGroupId
    ) {
      units.push({
        kind: 'COUPLE',
        key: `couple:${seat.seatGroupId}`,
        groupId: seat.seatGroupId,
        seats: [seat, next],
        primarySeat: seat,
      });
      idx += 2;
      continue;
    }
    units.push({
      kind: 'SINGLE',
      key: seat.seatId,
      seats: [seat],
      primarySeat: seat,
    });
    idx += 1;
  }
  return units;
}

function useShowtimeMovieArtwork(showtime) {
  const direct = showtime?.backdropUrl || showtime?.posterUrl || null;
  const normalizedTitle = showtime?.movieTitle?.trim().toLowerCase() || '';

  const catalogQuery = useQuery({
    queryKey: movieQueryKeys.list({ page: 1, pageSize: 100 }),
    queryFn: ({ signal }) => fetchPublicMovies({ page: 1, pageSize: 100 }, { signal }),
    enabled: !direct && Boolean(normalizedTitle) && import.meta.env.MODE !== 'test',
    staleTime: 5 * 60_000,
    retry: false,
  });

  if (direct) return direct;
  const movies = Array.isArray(catalogQuery.data?.data) ? catalogQuery.data.data : [];
  const matched = movies.find((movie) => movie?.title?.trim().toLowerCase() === normalizedTitle);
  return matched ? movieBackdrop(matched) || matched.posterUrl || null : null;
}

function formatShowtimeHeaderMeta(showtime) {
  const cinemaName = showtime?.cinemaName || '';
  const rawRoom = showtime?.roomName || '';
  const formatLabel = showtime?.format?.trim() || '';

  let roomLabel = rawRoom;
  if (rawRoom && formatLabel) {
    const escaped = formatLabel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const stripped = rawRoom.replace(new RegExp(`\\s*[-–·]\\s*${escaped}$`, 'i'), '').trim();
    if (stripped) roomLabel = stripped;
  }

  const startAt = showtime?.startAt;
  const clock = startAt ? formatVietnamClock(startAt) : '';
  const dateLabel = startAt
    ? formatVietnamDate(startAt, {
        weekday: 'long',
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
      })
    : '';

  return { cinemaName, roomLabel, formatLabel, clock, dateLabel };
}

function resolveSeatIndicatorState(seat, { isSelected, isCurrentHold }) {
  if (seat.physicalStatus !== 'ACTIVE' || seat.status === 'BLOCKED') return 'BLOCKED';
  if (seat.status === 'BOOKED') return 'BOOKED';
  if (seat.status === 'HELD' && !isCurrentHold) return 'HELD';
  if (isSelected) return 'SELECTED';
  if (isCurrentHold || seat.status === 'CURRENT_HOLD') return 'CURRENT_HOLD';
  if (seat.status === 'AVAILABLE') return 'AVAILABLE';
  return 'BLOCKED';
}

const SEAT_LEGEND_STATES = [
  ['AVAILABLE', 'Còn trống'],
  ['SELECTED', 'Đã chọn'],
  ['CURRENT_HOLD', 'Bạn đang giữ'],
  ['HELD', 'Người khác đang giữ'],
  ['BOOKED', 'Đã đặt'],
  ['BLOCKED', 'Không khả dụng'],
];

export function SeatMapPage() {
  const { showtimeId } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { accessToken } = useAuth();
  const { state, dispatch } = useBooking();

  const validShowtimeId = isValidUuid(showtimeId);
  const beamGradId = `tv4ProjectorGrad-${useId().replace(/:/g, '')}`;
  const etagRef = useRef(null);
  const cachedPayloadRef = useRef(null);
  const holdKeyRef = useRef(null);
  const mountedRef = useRef(true);
  const activeShowtimeIdRef = useRef(showtimeId);
  const stageRef = useRef(null);
  const screenBarRef = useRef(null);
  const seatScrollRef = useRef(null);
  const beamSvgRef = useRef(null);
  const beamPolygonRef = useRef(null);
  const beamRayRef = useRef(null);
  const seatButtonRefs = useRef(new Map());
  const beamAnimRef = useRef({ curX: null, curY: null, targetX: null, targetY: null, rafId: null });
  const lastPointerRef = useRef({
    active: false,
    clientX: null,
    clientY: null,
    pointerType: 'mouse',
  });
  const aimModeRef = useRef('idle');
  const aimTargetRef = useRef(null);
  const [focusedSeatId, setFocusedSeatId] = useState(null);
  const [hoveredSeatId, setHoveredSeatId] = useState(null);
  const [aimedSeatId, setAimedSeatId] = useState(null);
  const [pinnedPovSeatId, setPinnedPovSeatId] = useState(null);
  const [isTabVisible, setIsTabVisible] = useState(() =>
    typeof document === 'undefined' ? true : document.visibilityState === 'visible',
  );
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    activeShowtimeIdRef.current = showtimeId;
    holdKeyRef.current = null;
    setFocusedSeatId(null);
    setHoveredSeatId(null);
    setAimedSeatId(null);
    setPinnedPovSeatId(null);
    beamAnimRef.current.curX = null;
    beamAnimRef.current.curY = null;
    beamAnimRef.current.targetX = null;
    beamAnimRef.current.targetY = null;
    lastPointerRef.current = { active: false, clientX: null, clientY: null, pointerType: 'mouse' };
    aimModeRef.current = 'idle';
    aimTargetRef.current = null;
    if (validShowtimeId) {
      dispatch({ type: 'INIT_SHOWTIME', showtimeId });
      etagRef.current = null;
      cachedPayloadRef.current = null;
    }
  }, [dispatch, showtimeId, validShowtimeId]);

  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const handleVisibility = () => {
      setIsTabVisible(document.visibilityState === 'visible');
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, []);

  const seatMapQuery = useQuery({
    queryKey: bookingQueryKeys.showtimeSeats(showtimeId),
    enabled: validShowtimeId,
    retry: false,
    refetchOnWindowFocus: true,
    refetchInterval: isTabVisible ? SEAT_MAP_POLL_INTERVAL_MS : false,
    queryFn: async ({ signal }) => {
      const result = await fetchShowtimeSeats(showtimeId, {
        accessToken,
        ifNoneMatch: etagRef.current,
        signal,
      });
      if (result.notModified && cachedPayloadRef.current) {
        return cachedPayloadRef.current;
      }
      if (result.etag) {
        etagRef.current = result.etag;
      }
      cachedPayloadRef.current = result.data;
      return result.data;
    },
  });

  const syncAuthoritativeSeatMap = () => {
    etagRef.current = null;
    queryClient.invalidateQueries({ queryKey: bookingQueryKeys.showtimeSeats(showtimeId) });
  };

  const wsFeatureEnabled = isSeatAvailabilityWsEnabled();
  const { status: wsStatus } = useSeatAvailabilitySocket({
    showtimeId,
    enabled: wsFeatureEnabled && validShowtimeId && isTabVisible,
    onConnected: syncAuthoritativeSeatMap,
    onChanged: syncAuthoritativeSeatMap,
    onReconnected: syncAuthoritativeSeatMap,
  });

  const activeHold =
    state.activeHold && state.activeHold.showtimeId === showtimeId ? state.activeHold : null;
  const countdown = formatCountdown(activeHold?.expiresAt, nowMs);

  useEffect(() => {
    if (!activeHold?.expiresAt) return undefined;
    const interval = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(interval);
  }, [activeHold?.expiresAt]);

  useEffect(() => {
    if (activeHold && countdown.expired) {
      dispatch({
        type: 'HOLD_CLEARED',
        keepSelection: false,
        notice: 'Thời gian giữ ghế đã hết. Vui lòng chọn lại ghế nếu vẫn muốn đặt vé.',
      });
      etagRef.current = null;
      queryClient.invalidateQueries({ queryKey: bookingQueryKeys.showtimeSeats(showtimeId) });
    }
  }, [activeHold, countdown.expired, dispatch, queryClient, showtimeId]);

  const seats = useMemo(
    () => seatMapQuery.data?.seatMap?.seats ?? [],
    [seatMapQuery.data?.seatMap?.seats],
  );
  const showtime = seatMapQuery.data?.showtime ?? null;
  const movieArtworkUrl = useShowtimeMovieArtwork(showtime);
  const headerMeta = useMemo(() => formatShowtimeHeaderMeta(showtime), [showtime]);

  const heldSeatIdSet = useMemo(() => new Set(activeHold?.seatIds ?? []), [activeHold?.seatIds]);
  const hasLoadedSeatMap =
    Boolean(seatMapQuery.data?.seatMap) &&
    (!seatMapQuery.data?.showtime?.id || seatMapQuery.data.showtime.id === showtimeId) &&
    state.showtimeId === showtimeId;

  const reconciledSelection = useMemo(() => {
    if (!hasLoadedSeatMap) {
      return { nextIds: state.selectedSeatIds, removedSeats: [] };
    }
    return reconcileSelectedSeatIds(state.selectedSeatIds, seats, heldSeatIdSet);
  }, [hasLoadedSeatMap, state.selectedSeatIds, seats, heldSeatIdSet]);

  const effectiveSelectedSeatIds = reconciledSelection.nextIds;

  useEffect(() => {
    if (!hasLoadedSeatMap || reconciledSelection.removedSeats.length === 0) return;
    holdKeyRef.current = null;
    const removedCodes = reconciledSelection.removedSeats
      .map((seat) => seat.seatCode)
      .filter(Boolean)
      .join(', ');
    dispatch({
      type: 'SET_SELECTED_SEATS',
      seatIds: reconciledSelection.nextIds,
      notice: removedCodes
        ? `Ghế ${removedCodes} không còn khả dụng và đã được bỏ khỏi lựa chọn của bạn.`
        : 'Một số ghế bạn chọn không còn khả dụng và đã được bỏ khỏi lựa chọn.',
    });
  }, [dispatch, hasLoadedSeatMap, reconciledSelection]);

  const selectedSeatIdSet = useMemo(
    () => new Set(effectiveSelectedSeatIds),
    [effectiveSelectedSeatIds],
  );
  const rows = useMemo(() => groupSeatsByRow(seats), [seats]);
  const maxSeatsInRow = useMemo(
    () => rows.reduce((max, row) => Math.max(max, row.seats.length), 0),
    [rows],
  );
  const seatSubtotalVnd = useMemo(
    () => computeSeatSubtotal(effectiveSelectedSeatIds, seats),
    [seats, effectiveSelectedSeatIds],
  );
  const activePinnedSeatId = useMemo(() => {
    if (effectiveSelectedSeatIds.length === 0) return null;
    if (pinnedPovSeatId && selectedSeatIdSet.has(pinnedPovSeatId)) {
      return pinnedPovSeatId;
    }
    return effectiveSelectedSeatIds[effectiveSelectedSeatIds.length - 1] ?? null;
  }, [effectiveSelectedSeatIds, pinnedPovSeatId, selectedSeatIdSet]);

  const focusedSeat = useMemo(() => {
    if (focusedSeatId) {
      const found = seats.find((item) => item.seatId === focusedSeatId);
      if (found) return found;
    }
    if (effectiveSelectedSeatIds.length > 0) {
      return seats.find((item) => item.seatId === effectiveSelectedSeatIds[0]) ?? null;
    }
    return null;
  }, [focusedSeatId, seats, effectiveSelectedSeatIds]);

  const povSeat = useMemo(() => {
    if (activePinnedSeatId) {
      const pinned = seats.find((item) => item.seatId === activePinnedSeatId);
      if (pinned) return pinned;
    }
    return focusedSeat;
  }, [activePinnedSeatId, seats, focusedSeat]);

  const fallbackBeamSeatId = useMemo(() => {
    if (rows.length === 0) return null;
    const midRow = rows[Math.floor(rows.length / 2)];
    if (!midRow?.seats?.length) return null;
    return midRow.seats[Math.floor(midRow.seats.length / 2)]?.seatId ?? null;
  }, [rows]);

  const renderBeamFrame = useCallback(() => {
    const anim = beamAnimRef.current;
    anim.rafId = null;
    const stageEl = stageRef.current;
    const screenEl = screenBarRef.current;
    const svgEl = beamSvgRef.current;
    const polygonEl = beamPolygonRef.current;
    const rayEl = beamRayRef.current;
    if (!stageEl || !screenEl || !svgEl || !polygonEl || !rayEl) return;

    const stageRect = stageEl.getBoundingClientRect();
    const screenRect = screenEl.getBoundingClientRect();
    if (!stageRect.width || !stageRect.height || !screenRect.width) return;

    svgEl.setAttribute('viewBox', `0 0 ${stageRect.width} ${stageRect.height}`);
    if (anim.targetX === null || anim.targetY === null) return;

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (anim.curX === null || anim.curY === null || prefersReducedMotion) {
      anim.curX = anim.targetX;
      anim.curY = anim.targetY;
    } else {
      anim.curX += (anim.targetX - anim.curX) * 0.22;
      anim.curY += (anim.targetY - anim.curY) * 0.22;
    }

    const topLeftX = screenRect.left - stageRect.left;
    const topRightX = screenRect.right - stageRect.left;
    const topY = screenRect.bottom - stageRect.top;
    const spread = Math.max(48, Math.min(92, stageRect.width * 0.1));
    const clampedX = Math.max(16, Math.min(stageRect.width - 16, anim.curX));
    const tipY = Math.max(topY + 18, Math.min(stageRect.height - 18, anim.curY));
    const coneBottomY = Math.min(stageRect.height, tipY + 24);

    polygonEl.setAttribute(
      'points',
      `${topLeftX},${topY} ${topRightX},${topY} ${clampedX + spread},${coneBottomY} ${clampedX - spread},${coneBottomY}`,
    );
    rayEl.setAttribute('x1', String((topLeftX + topRightX) / 2));
    rayEl.setAttribute('y1', String(topY));
    rayEl.setAttribute('x2', String(clampedX));
    rayEl.setAttribute('y2', String(tipY));

    const pct = Math.max(15, Math.min(85, ((clampedX - topLeftX) / screenRect.width) * 100));
    screenEl.style.setProperty('--spot-pct', `${pct.toFixed(1)}%`);

    if (
      !prefersReducedMotion &&
      (Math.abs(anim.targetX - anim.curX) > 0.6 || Math.abs(anim.targetY - anim.curY) > 0.6)
    ) {
      anim.rafId = window.requestAnimationFrame(renderBeamFrame);
    }
  }, []);

  const scheduleBeamCoords = useCallback(
    (targetX, targetY) => {
      const anim = beamAnimRef.current;
      anim.targetX = targetX;
      anim.targetY = targetY;
      const prefersReducedMotion =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (prefersReducedMotion) {
        if (anim.rafId !== null && typeof window !== 'undefined') {
          window.cancelAnimationFrame(anim.rafId);
          anim.rafId = null;
        }
        renderBeamFrame();
        return;
      }
      if (!anim.rafId && typeof window !== 'undefined' && window.requestAnimationFrame) {
        anim.rafId = window.requestAnimationFrame(renderBeamFrame);
      }
    },
    [renderBeamFrame],
  );

  const aimBeamAtPointer = useCallback(
    (clientX, clientY) => {
      const stageEl = stageRef.current;
      if (!stageEl) return;
      const stageRect = stageEl.getBoundingClientRect();
      if (!stageRect.width || !stageRect.height) return;
      scheduleBeamCoords(clientX - stageRect.left, clientY - stageRect.top);
    },
    [scheduleBeamCoords],
  );

  const aimBeamAtSeat = useCallback(
    (targetSeatId) => {
      if (!targetSeatId) return;
      const stageEl = stageRef.current;
      const btnEl = seatButtonRefs.current.get(targetSeatId);
      if (!stageEl || !btnEl) return;
      const stageRect = stageEl.getBoundingClientRect();
      const seatRect = btnEl.getBoundingClientRect();
      if (!stageRect.width || !seatRect.width) return;

      scheduleBeamCoords(
        seatRect.left - stageRect.left + seatRect.width / 2,
        seatRect.top - stageRect.top + seatRect.height / 2,
      );
    },
    [scheduleBeamCoords],
  );

  const effectiveBeamSeatId =
    aimModeRef.current === 'seat'
      ? aimTargetRef.current?.seatId || aimedSeatId || focusedSeat?.seatId || fallbackBeamSeatId
      : aimModeRef.current === 'pointer'
        ? hoveredSeatId ||
          aimTargetRef.current?.seatId ||
          aimedSeatId ||
          focusedSeat?.seatId ||
          fallbackBeamSeatId
        : aimedSeatId || focusedSeat?.seatId || fallbackBeamSeatId;

  const syncPointerHoverUnderCursor = useCallback(() => {
    const ptr = lastPointerRef.current;
    const stageEl = stageRef.current;
    if (
      aimModeRef.current !== 'pointer' ||
      !ptr.active ||
      ptr.pointerType !== 'mouse' ||
      ptr.clientX === null ||
      ptr.clientY === null ||
      !stageEl ||
      typeof document === 'undefined' ||
      typeof document.elementFromPoint !== 'function'
    ) {
      return false;
    }
    const hit = document.elementFromPoint(ptr.clientX, ptr.clientY);
    const seatBtn = hit?.closest?.('button[data-seat-id]') ?? null;
    if (seatBtn && stageEl.contains(seatBtn)) {
      const seatId = seatBtn.getAttribute('data-seat-id');
      if (seatId) {
        setHoveredSeatId((prev) => (prev === seatId ? prev : seatId));
        setFocusedSeatId((prev) => (prev === seatId ? prev : seatId));
        setAimedSeatId((prev) => (prev === seatId ? prev : seatId));
        aimTargetRef.current = {
          mode: 'pointer',
          seatId,
          clientX: ptr.clientX,
          clientY: ptr.clientY,
        };
        aimBeamAtPointer(ptr.clientX, ptr.clientY);
        return true;
      }
    }
    setHoveredSeatId((prev) => (prev === null ? prev : null));
    aimTargetRef.current = null;
    return false;
  }, [aimBeamAtPointer]);

  const handleStagePointerMove = useCallback(
    (event) => {
      if (event.pointerType && event.pointerType !== 'mouse') return;
      const prevPtr = lastPointerRef.current;
      const moved = prevPtr.clientX !== event.clientX || prevPtr.clientY !== event.clientY;
      // Ignore synthetic pointermove fired at the same viewport coords while in keyboard/touch mode.
      if (aimModeRef.current === 'seat' && !moved) return;

      aimModeRef.current = 'pointer';
      lastPointerRef.current = {
        active: true,
        clientX: event.clientX,
        clientY: event.clientY,
        pointerType: 'mouse',
      };
      const stageEl = stageRef.current;
      const seatBtn = event.target?.closest?.('button[data-seat-id]') ?? null;
      if (seatBtn && stageEl?.contains(seatBtn)) {
        const seatId = seatBtn.getAttribute('data-seat-id');
        if (seatId) {
          setHoveredSeatId((prev) => (prev === seatId ? prev : seatId));
          setFocusedSeatId((prev) => (prev === seatId ? prev : seatId));
          setAimedSeatId((prev) => (prev === seatId ? prev : seatId));
          aimTargetRef.current = {
            mode: 'pointer',
            seatId,
            clientX: event.clientX,
            clientY: event.clientY,
          };
          aimBeamAtPointer(event.clientX, event.clientY);
          return;
        }
      }
      setHoveredSeatId((prev) => (prev === null ? prev : null));
      aimTargetRef.current = null;
      const fallbackId = aimedSeatId || focusedSeat?.seatId || fallbackBeamSeatId;
      if (fallbackId) aimBeamAtSeat(fallbackId);
    },
    [aimBeamAtPointer, aimBeamAtSeat, aimedSeatId, fallbackBeamSeatId, focusedSeat?.seatId],
  );

  const handleStagePointerLeave = useCallback(() => {
    lastPointerRef.current = { ...lastPointerRef.current, active: false };
    if (aimModeRef.current === 'pointer') {
      aimModeRef.current = 'idle';
      aimTargetRef.current = null;
    }
    setHoveredSeatId((prev) => (prev === null ? prev : null));
    if (activePinnedSeatId) {
      setAimedSeatId((prev) => (prev === activePinnedSeatId ? prev : activePinnedSeatId));
      aimBeamAtSeat(activePinnedSeatId);
    }
  }, [activePinnedSeatId, aimBeamAtSeat]);

  const handleStagePointerDown = useCallback((event) => {
    if (event.pointerType && event.pointerType !== 'mouse') {
      aimModeRef.current = 'seat';
      lastPointerRef.current = {
        ...lastPointerRef.current,
        active: false,
        pointerType: event.pointerType,
      };
      setHoveredSeatId((prev) => (prev === null ? prev : null));
    }
  }, []);

  useEffect(() => {
    if (
      aimModeRef.current === 'pointer' &&
      aimTargetRef.current?.mode === 'pointer' &&
      lastPointerRef.current.active &&
      lastPointerRef.current.clientX !== null &&
      lastPointerRef.current.clientY !== null
    ) {
      aimBeamAtPointer(lastPointerRef.current.clientX, lastPointerRef.current.clientY);
    } else if (effectiveBeamSeatId) {
      aimBeamAtSeat(effectiveBeamSeatId);
    }
    const handleReflow = () => {
      if (
        aimModeRef.current === 'pointer' &&
        lastPointerRef.current.active &&
        lastPointerRef.current.pointerType === 'mouse'
      ) {
        if (syncPointerHoverUnderCursor()) return;
      }
      const fallbackId =
        aimModeRef.current === 'seat'
          ? aimTargetRef.current?.seatId || aimedSeatId || focusedSeat?.seatId || fallbackBeamSeatId
          : aimedSeatId || focusedSeat?.seatId || fallbackBeamSeatId;
      if (fallbackId) aimBeamAtSeat(fallbackId);
    };
    window.addEventListener('resize', handleReflow);
    const scrollEl = seatScrollRef.current;
    if (scrollEl) scrollEl.addEventListener('scroll', handleReflow, { passive: true });
    return () => {
      window.removeEventListener('resize', handleReflow);
      if (scrollEl) scrollEl.removeEventListener('scroll', handleReflow);
    };
  }, [
    aimBeamAtPointer,
    aimBeamAtSeat,
    aimedSeatId,
    effectiveBeamSeatId,
    fallbackBeamSeatId,
    focusedSeat?.seatId,
    rows,
    syncPointerHoverUnderCursor,
  ]);

  useEffect(
    () => () => {
      const anim = beamAnimRef.current;
      if (anim.rafId !== null && typeof window !== 'undefined') {
        window.cancelAnimationFrame(anim.rafId);
        anim.rafId = null;
      }
    },
    [],
  );
  const { maxCol, maxRow } = useMemo(() => {
    if (seats.length === 0) return { maxCol: 10, maxRow: 7 };
    const maxX = Math.max(...seats.map((item) => Number(item.positionX ?? 0)));
    const maxY = Math.max(...seats.map((item) => Number(item.positionY ?? 0)));
    return { maxCol: maxX + 1, maxRow: maxY + 1 };
  }, [seats]);

  const holdMutation = useMutation({
    mutationFn: async ({ targetShowtimeId, targetSeatIds, replaceHoldId, replaceHoldToken }) => {
      const fingerprint = JSON.stringify({
        showtimeId: targetShowtimeId,
        seatIds: [...targetSeatIds].sort(),
        replaceHoldId: replaceHoldId ?? null,
      });
      let key;
      if (state.holdIdempotencyKey && state.holdRequestFingerprint === fingerprint) {
        key = state.holdIdempotencyKey;
      } else if (holdKeyRef.current?.fingerprint === fingerprint) {
        key = holdKeyRef.current.key;
      } else {
        key = createIdempotencyKey();
      }
      holdKeyRef.current = { fingerprint, key };
      dispatch({ type: 'ENSURE_HOLD_KEY', key, fingerprint });
      const res = await createSeatHold(
        targetShowtimeId,
        {
          seatIds: targetSeatIds,
          replaceHoldId,
          replaceHoldToken,
        },
        { accessToken, idempotencyKey: key },
      );
      return res?.data ?? null;
    },
    onSuccess: (holdData, variables) => {
      queryClient.invalidateQueries({
        queryKey: bookingQueryKeys.showtimeSeats(variables.targetShowtimeId),
      });
      if (!mountedRef.current || activeShowtimeIdRef.current !== variables.targetShowtimeId) {
        return;
      }
      holdKeyRef.current = null;
      if (holdData) {
        const finalSeatIds = holdData.seatIds ?? variables.targetSeatIds;
        const computedTotal = computeSeatSubtotal(finalSeatIds, seats);
        dispatch({
          type: 'HOLD_CREATED',
          hold: {
            holdId: holdData.holdId,
            holdToken: holdData.holdToken ?? null,
            showtimeId: holdData.showtimeId ?? variables.targetShowtimeId,
            seatIds: finalSeatIds,
            expiresAt: holdData.expiresAt,
            seatTotalVnd: computedTotal,
            showtime,
            seatsSnapshot: seats.filter((s) => finalSeatIds.includes(s.seatId)),
          },
        });
      }
      etagRef.current = null;
    },
    onError: (error, variables) => {
      const isCurrent =
        mountedRef.current && activeShowtimeIdRef.current === variables.targetShowtimeId;
      if (
        error?.code === 'SEAT_CONFLICT' ||
        error?.code === 'HOLD_EXPIRED' ||
        error?.code === 'GUEST_SESSION_REQUIRED'
      ) {
        queryClient.invalidateQueries({
          queryKey: bookingQueryKeys.showtimeSeats(variables.targetShowtimeId),
        });
        if (isCurrent) {
          etagRef.current = null;
        }
      }
      if (!isCurrent) return;
      if (error?.code === 'IDEMPOTENCY_CONFLICT') {
        holdKeyRef.current = null;
        dispatch({ type: 'ROTATE_HOLD_KEY' });
      }
      if (error?.code === 'HOLD_EXPIRED' || error?.code === 'HOLD_ALREADY_CONVERTED') {
        holdKeyRef.current = null;
        dispatch({
          type: 'HOLD_CLEARED',
          keepSelection: false,
          notice: getBookingErrorMessage(error),
        });
      } else {
        dispatch({ type: 'SET_NOTICE', notice: getBookingErrorMessage(error) });
      }
    },
  });

  const releaseMutation = useMutation({
    mutationFn: async ({ targetHoldId, targetHoldToken }) => {
      if (!targetHoldId) return null;
      return releaseSeatHold(targetHoldId, {
        accessToken,
        holdToken: targetHoldToken,
      });
    },
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({
        queryKey: bookingQueryKeys.showtimeSeats(variables.targetShowtimeId),
      });
      if (!mountedRef.current || activeShowtimeIdRef.current !== variables.targetShowtimeId) {
        return;
      }
      dispatch({
        type: 'HOLD_CLEARED',
        keepSelection: false,
        notice: 'Đã hủy giữ ghế thành công.',
      });
      etagRef.current = null;
    },
    onError: (error, variables) => {
      queryClient.invalidateQueries({
        queryKey: bookingQueryKeys.showtimeSeats(variables.targetShowtimeId),
      });
      if (!mountedRef.current || activeShowtimeIdRef.current !== variables.targetShowtimeId) {
        return;
      }
      if (error?.code === 'HOLD_NOT_FOUND' || error?.status === 404) {
        dispatch({
          type: 'HOLD_CLEARED',
          keepSelection: false,
          notice: 'Lượt giữ ghế trước đó đã hết hạn hoặc không còn tồn tại.',
        });
      } else {
        dispatch({ type: 'SET_NOTICE', notice: getBookingErrorMessage(error) });
      }
      etagRef.current = null;
    },
  });

  if (!validShowtimeId) {
    return (
      <section className="mx-auto max-w-2xl space-y-4">
        <EmptyState
          title="Mã suất chiếu không hợp lệ"
          description="Vui lòng chọn lại một suất chiếu đang mở bán."
        />
        <Button asChild variant="outline">
          <Link to="/">Về trang chủ</Link>
        </Button>
      </section>
    );
  }

  if (seatMapQuery.isPending) {
    return <LoadingState label="Đang tải sơ đồ ghế…" />;
  }

  if (seatMapQuery.isError) {
    return (
      <section className="mx-auto max-w-2xl space-y-4">
        <ErrorState
          message={getBookingErrorMessage(seatMapQuery.error)}
          onRetry={() => {
            etagRef.current = null;
            seatMapQuery.refetch();
          }}
        />
        <Button asChild variant="outline">
          <Link to="/">Về trang chủ</Link>
        </Button>
      </section>
    );
  }

  const selectionMatchesHold =
    Boolean(activeHold) &&
    activeHold.seatIds.length === effectiveSelectedSeatIds.length &&
    activeHold.seatIds.every((id) => selectedSeatIdSet.has(id));

  const selectedSeats = seats.filter((s) => selectedSeatIdSet.has(s.seatId));
  const hoveredSeat = hoveredSeatId
    ? (seats.find((s) => s.seatId === hoveredSeatId) ?? null)
    : null;
  const hoveredSeatGroupId =
    hoveredSeat?.seatType === 'COUPLE' && hoveredSeat?.seatGroupId ? hoveredSeat.seatGroupId : null;

  function handleSeatFocus(seatId, event) {
    setFocusedSeatId(seatId);
    setAimedSeatId(seatId);
    const isKeyboardOrTouch =
      !lastPointerRef.current.active ||
      lastPointerRef.current.pointerType !== 'mouse' ||
      (typeof event?.currentTarget?.matches === 'function' &&
        event.currentTarget.matches(':focus-visible'));
    if (isKeyboardOrTouch) {
      aimModeRef.current = 'seat';
      aimTargetRef.current = { mode: 'seat', seatId };
      lastPointerRef.current = { ...lastPointerRef.current, active: false };
      setHoveredSeatId((prev) => (prev === null ? prev : null));
      aimBeamAtSeat(seatId);
    }
  }

  function handleSeatClick(seat) {
    setFocusedSeatId(seat.seatId);
    setAimedSeatId(seat.seatId);
    if (!lastPointerRef.current.active || lastPointerRef.current.pointerType !== 'mouse') {
      aimModeRef.current = 'seat';
      aimTargetRef.current = { mode: 'seat', seatId: seat.seatId };
      lastPointerRef.current = { ...lastPointerRef.current, active: false };
      setHoveredSeatId((prev) => (prev === null ? prev : null));
      aimBeamAtSeat(seat.seatId);
    }
    const { nextIds, error } = toggleSeatSelection(
      effectiveSelectedSeatIds,
      seat,
      seats,
      heldSeatIdSet,
    );
    if (nextIds.includes(seat.seatId)) {
      setPinnedPovSeatId(seat.seatId);
    } else if (nextIds.length > 0) {
      setPinnedPovSeatId(
        nextIds.includes(activePinnedSeatId) ? activePinnedSeatId : nextIds[nextIds.length - 1],
      );
    } else {
      setPinnedPovSeatId(null);
    }
    dispatch({ type: 'SET_SELECTED_SEATS', seatIds: nextIds, notice: error });
  }

  function handleSelectPovSeat(seatId) {
    setPinnedPovSeatId(seatId);
    setFocusedSeatId(seatId);
    setAimedSeatId(seatId);
    aimModeRef.current = 'seat';
    aimTargetRef.current = { mode: 'seat', seatId };
    aimBeamAtSeat(seatId);
  }

  return (
    <div className="tv4-seat-map-scope w-full space-y-6">
      <header className="flex flex-col gap-4 rounded-xl border border-border bg-surface p-5 md:flex-row md:items-center md:justify-between">
        <div className="space-y-2">
          <p className="text-xs font-bold uppercase tracking-[0.18em] text-primary">
            Chọn ghế đặt vé
          </p>
          <h1
            className="font-sans text-2xl font-bold leading-[1.3] text-foreground md:text-3xl"
            style={{ fontFamily: 'var(--font-sans)' }}
          >
            {showtime?.movieTitle || 'Suất chiếu'}
          </h1>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-0.5 text-sm">
            {(headerMeta.cinemaName || headerMeta.roomLabel) && (
              <span className="inline-flex items-center gap-1.5 text-foreground">
                <MapPin aria-hidden="true" size={15} className="shrink-0 text-primary" />
                {headerMeta.cinemaName && (
                  <strong className="font-semibold">{headerMeta.cinemaName}</strong>
                )}
                {headerMeta.cinemaName && headerMeta.roomLabel && (
                  <span aria-hidden="true" className="text-muted-foreground">
                    ·
                  </span>
                )}
                {headerMeta.roomLabel && (
                  <span className="text-muted-foreground">{headerMeta.roomLabel}</span>
                )}
              </span>
            )}
            {headerMeta.formatLabel && (
              <span className="inline-flex items-center rounded border border-primary/45 bg-primary/10 px-2 py-0.5 text-xs font-bold text-primary">
                {headerMeta.formatLabel}
              </span>
            )}
            {(headerMeta.clock || headerMeta.dateLabel) && (
              <span className="inline-flex items-center gap-1.5">
                <CalendarClock aria-hidden="true" size={15} className="shrink-0 text-primary" />
                {headerMeta.clock && (
                  <strong className="font-extrabold tabular-nums text-primary">
                    {headerMeta.clock}
                  </strong>
                )}
                {headerMeta.dateLabel && (
                  <span className="text-muted-foreground">{headerMeta.dateLabel}</span>
                )}
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {wsStatus === 'connected' && (
            <span
              data-testid="ws-availability-status"
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-elevated px-2.5 py-1.5 text-xs font-medium text-primary"
            >
              <span aria-hidden="true" className="h-2 w-2 rounded-full bg-primary" />
              Trực tiếp
            </span>
          )}
          {wsStatus === 'reconnecting' && (
            <span data-testid="ws-availability-status" className="sr-only">
              Đang kết nối lại · Đồng bộ 5 giây
            </span>
          )}
          {(wsStatus === 'disabled' || wsStatus === 'unavailable') && (
            <span data-testid="ws-availability-status" className="sr-only">
              Đồng bộ 5 giây
            </span>
          )}
          {activeHold && !countdown.expired && (
            <div
              aria-live="polite"
              className="inline-flex items-center gap-2 rounded-lg border border-seat-current-hold bg-surface-elevated px-3 py-2 text-sm font-bold text-seat-current-hold"
            >
              <Clock3 aria-hidden="true" size={16} />
              <span>Giữ ghế: {countdown.label}</span>
            </div>
          )}
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              etagRef.current = null;
              seatMapQuery.refetch();
            }}
            disabled={seatMapQuery.isFetching}
          >
            <RefreshCw aria-hidden="true" size={15} className="mr-1.5" />
            Làm mới
          </Button>
        </div>
      </header>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_25rem] xl:grid-cols-[minmax(0,1fr)_27rem]">
        <section
          aria-label="Sơ đồ ghế phòng chiếu"
          className="min-w-0 space-y-6 rounded-xl border border-border bg-surface p-5 md:p-6"
        >
          {rows.length === 0 ? (
            <div className="relative overflow-hidden rounded-xl pb-3 pt-1">
              <div className="relative z-10 mb-6 px-4 pt-3 text-center text-cinematic-foreground">
                <div
                  aria-hidden="true"
                  className="tv4-screen-bar mx-auto mb-2.5 h-2.5 w-4/5 rounded-full bg-cinematic-action shadow-[0_6px_28px_rgba(234,196,110,0.28)]"
                />
                <span className="text-xs font-bold uppercase tracking-[0.24em] text-foreground/85">
                  Màn hình chiếu
                </span>
              </div>
              <EmptyState
                title="Chưa có sơ đồ ghế"
                description="Suất chiếu này chưa có ghế mở bán."
              />
            </div>
          ) : (
            <div
              ref={seatScrollRef}
              role="region"
              aria-label="Bản đồ ghế có thể cuộn ngang"
              tabIndex={0}
              className="relative max-w-full overflow-x-auto px-2 py-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
            >
              <div
                ref={stageRef}
                onPointerMove={handleStagePointerMove}
                onPointerLeave={handleStagePointerLeave}
                onPointerDown={handleStagePointerDown}
                className="relative mx-auto w-max min-w-full rounded-xl pb-3 pt-1"
              >
                {/* Projector light cone sharing the same coordinate system as screen bar & rows */}
                <svg
                  ref={beamSvgRef}
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 z-0 h-full w-full"
                  preserveAspectRatio="none"
                >
                  <defs>
                    <linearGradient id={beamGradId} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" style={{ stopColor: 'var(--tv4-beam-top)' }} />
                      <stop offset="68%" style={{ stopColor: 'var(--tv4-beam-mid)' }} />
                      <stop offset="100%" stopColor="transparent" />
                    </linearGradient>
                  </defs>
                  <polygon
                    ref={beamPolygonRef}
                    points="0,0 0,0 0,0 0,0"
                    fill={`url(#${beamGradId})`}
                  />
                  <line
                    ref={beamRayRef}
                    x1="0"
                    y1="0"
                    x2="0"
                    y2="0"
                    stroke="var(--tv4-beam-ray)"
                    strokeWidth="1.2"
                    strokeDasharray="4 6"
                  />
                </svg>

                <div className="relative z-10 mb-6 px-8 pt-3 text-center text-cinematic-foreground">
                  <div
                    ref={screenBarRef}
                    aria-hidden="true"
                    className="tv4-screen-bar mx-auto mb-2.5 h-2.5 w-4/5 rounded-full bg-cinematic-action shadow-[0_6px_28px_rgba(234,196,110,0.28)]"
                  />
                  <span className="text-xs font-bold uppercase tracking-[0.24em] text-foreground/85">
                    Màn hình chiếu
                  </span>
                </div>

                <div className="relative z-10 flex flex-col items-center gap-0">
                  {rows.map((row) => (
                    <div key={row.rowLabel} className="flex items-center gap-2">
                      <span
                        aria-hidden="true"
                        className="w-6 text-center text-sm font-bold text-muted-foreground"
                      >
                        {row.rowLabel}
                      </span>
                      <div className="flex items-center gap-0">
                        {(() => {
                          const rowUnits = groupRowSeatUnits(row.seats);
                          return rowUnits.map((unit, unitIndex) => {
                            const prevUnit = unitIndex > 0 ? rowUnits[unitIndex - 1] : null;
                            const prevLastSeat = prevUnit
                              ? prevUnit.seats[prevUnit.seats.length - 1]
                              : null;
                            const currFirstSeat = unit.seats[0];
                            const prevCol = Number.isInteger(prevLastSeat?.positionX)
                              ? prevLastSeat.positionX
                              : Number.isInteger(prevLastSeat?.seatNumber)
                                ? prevLastSeat.seatNumber
                                : null;
                            const currCol = Number.isInteger(currFirstSeat?.positionX)
                              ? currFirstSeat.positionX
                              : Number.isInteger(currFirstSeat?.seatNumber)
                                ? currFirstSeat.seatNumber
                                : null;
                            const isAisleBreak =
                              prevCol !== null && currCol !== null && currCol - prevCol > 1;

                            if (unit.kind === 'COUPLE') {
                              const [firstSeat, secondSeat] = unit.seats;
                              const isCurrentHold = unit.seats.some((s) =>
                                heldSeatIdSet.has(s.seatId),
                              );
                              const isSelected = unit.seats.every((s) =>
                                selectedSeatIdSet.has(s.seatId),
                              );
                              const selectable = unit.seats.every((s) =>
                                isSeatSelectable(s, heldSeatIdSet),
                              );
                              const hasBlocked = unit.seats.some(
                                (s) => s.physicalStatus !== 'ACTIVE' || s.status === 'BLOCKED',
                              );
                              const hasBooked = unit.seats.some((s) => s.status === 'BOOKED');
                              const hasOtherHold = unit.seats.some(
                                (s) => s.status === 'HELD' && !heldSeatIdSet.has(s.seatId),
                              );
                              const pairState = hasBlocked
                                ? 'BLOCKED'
                                : hasBooked
                                  ? 'BOOKED'
                                  : hasOtherHold
                                    ? 'HELD'
                                    : isSelected
                                      ? 'SELECTED'
                                      : isCurrentHold
                                        ? 'CURRENT_HOLD'
                                        : 'AVAILABLE';
                              const statusLabel = SEAT_STATUS_LABELS[pairState] ?? pairState;
                              const isHovered =
                                hoveredSeatGroupId === unit.groupId ||
                                unit.seats.some((s) => s.seatId === hoveredSeatId);
                              const isPovActive = unit.seats.some(
                                (s) => s.seatId === povSeat?.seatId,
                              );
                              const combinedPrice = Number.isInteger(firstSeat.groupPriceVnd)
                                ? firstSeat.groupPriceVnd
                                : (firstSeat.priceVnd ?? 0) + (secondSeat.priceVnd ?? 0);
                              const pairCode = `${firstSeat.seatCode}–${secondSeat.seatCode}`;
                              const pairDisplayPrice = `${formatVnd(combinedPrice)}/cặp`;
                              const PairIcon =
                                pairState === 'SELECTED'
                                  ? Check
                                  : pairState === 'CURRENT_HOLD'
                                    ? Diamond
                                    : pairState === 'BLOCKED'
                                      ? X
                                      : pairState === 'HELD'
                                        ? Lock
                                        : null;

                              return (
                                <span
                                  key={unit.key}
                                  data-aisle-break={isAisleBreak ? 'true' : undefined}
                                  className={cn(
                                    'inline-flex p-[2px]',
                                    isAisleBreak
                                      ? maxSeatsInRow <= 10
                                        ? 'ml-3.5 sm:ml-4'
                                        : 'ml-3'
                                      : '',
                                  )}
                                >
                                  <button
                                    ref={(node) => {
                                      for (const member of unit.seats) {
                                        if (node) seatButtonRefs.current.set(member.seatId, node);
                                        else seatButtonRefs.current.delete(member.seatId);
                                      }
                                    }}
                                    type="button"
                                    data-seat-id={firstSeat.seatId}
                                    data-seat-tier="COUPLE"
                                    data-seat-state={pairState}
                                    data-couple-group={unit.groupId}
                                    disabled={!selectable}
                                    aria-disabled={!selectable}
                                    aria-pressed={isSelected}
                                    aria-label={`Ghế ${pairCode}, ${SEAT_TYPE_LABELS.COUPLE}, ${pairDisplayPrice}, ${statusLabel}`}
                                    onFocus={(event) => handleSeatFocus(firstSeat.seatId, event)}
                                    onClick={() => handleSeatClick(firstSeat)}
                                    className={cn(
                                      'relative rounded-lg p-0 transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed',
                                      selectable ? 'cursor-pointer' : 'opacity-75',
                                      selectable && isHovered
                                        ? cn(
                                            'z-10 scale-[1.04]',
                                            !activePinnedSeatId &&
                                              'ring-2 ring-primary ring-offset-1 ring-offset-surface [&>span]:border-primary',
                                            !isSelected && '[&>span]:bg-surface-hover',
                                          )
                                        : '',
                                      !selectable && isHovered
                                        ? 'ring-1 ring-border-interactive ring-offset-1 ring-offset-surface'
                                        : '',
                                      !isHovered && isPovActive && !isSelected
                                        ? 'ring-2 ring-primary/60 ring-offset-1 ring-offset-surface'
                                        : '',
                                    )}
                                  >
                                    <span
                                      className={cn(
                                        'inline-flex flex-col items-center justify-center rounded-lg border bg-surface px-2 font-bold',
                                        maxSeatsInRow <= 10
                                          ? 'min-h-14 min-w-[7.25rem] gap-1 text-xs sm:min-h-16 sm:min-w-[8.25rem] sm:text-sm xl:min-h-[4.5rem] xl:min-w-[9.25rem]'
                                          : 'min-h-13 min-w-[6.75rem] gap-0.5 text-xs sm:min-h-14 sm:min-w-[7.25rem] xl:min-h-16 xl:min-w-[8.25rem]',
                                        pairState === 'AVAILABLE' && 'text-seat-available',
                                        pairState === 'SELECTED' &&
                                          'bg-seat-selected text-seat-selected-foreground',
                                        pairState === 'CURRENT_HOLD' && 'text-seat-current-hold',
                                        pairState === 'HELD' && 'text-seat-held',
                                        pairState === 'BOOKED' && 'border-dashed text-seat-booked',
                                        pairState === 'BLOCKED' && 'text-seat-blocked',
                                      )}
                                    >
                                      <span
                                        aria-hidden="true"
                                        className="flex items-center justify-center"
                                      >
                                        {PairIcon ? (
                                          <PairIcon
                                            size={maxSeatsInRow <= 10 ? 22 : 18}
                                            strokeWidth={2.5}
                                            fill="none"
                                          />
                                        ) : (
                                          <SeatGlyph
                                            type="COUPLE"
                                            size={maxSeatsInRow <= 10 ? 30 : 26}
                                            filled={pairState === 'BOOKED'}
                                          />
                                        )}
                                      </span>
                                      <span className="tracking-tight">{pairCode}</span>
                                      <span className="sr-only">{statusLabel}</span>
                                    </span>
                                  </button>
                                </span>
                              );
                            }

                            const seat = unit.primarySeat;
                            const isCurrentHold = heldSeatIdSet.has(seat.seatId);
                            const isSelected = selectedSeatIdSet.has(seat.seatId);
                            const selectable = isSeatSelectable(seat, heldSeatIdSet);
                            const isHovered = hoveredSeatId === seat.seatId;
                            const isPovActive = povSeat?.seatId === seat.seatId;
                            const seatState = resolveSeatIndicatorState(seat, {
                              isSelected,
                              isCurrentHold,
                            });
                            const statusLabel =
                              seat.physicalStatus !== 'ACTIVE' || seat.status === 'BLOCKED'
                                ? SEAT_STATUS_LABELS.BLOCKED
                                : seat.status === 'BOOKED'
                                  ? SEAT_STATUS_LABELS.BOOKED
                                  : seat.status === 'HELD' && !isCurrentHold
                                    ? SEAT_STATUS_LABELS.HELD
                                    : isSelected
                                      ? SEAT_STATUS_LABELS.SELECTED
                                      : isCurrentHold || seat.status === 'CURRENT_HOLD'
                                        ? SEAT_STATUS_LABELS.CURRENT_HOLD
                                        : (SEAT_STATUS_LABELS[seat.status] ?? seat.status);
                            const displayPrice =
                              seat.seatType === 'COUPLE' && Number.isInteger(seat.groupPriceVnd)
                                ? `${formatVnd(seat.groupPriceVnd)}/cặp`
                                : formatVnd(seat.priceVnd ?? 0);

                            return (
                              <span
                                key={unit.key}
                                data-aisle-break={isAisleBreak ? 'true' : undefined}
                                className={cn(
                                  'inline-flex p-[2px]',
                                  isAisleBreak
                                    ? maxSeatsInRow <= 10
                                      ? 'ml-3.5 sm:ml-4'
                                      : 'ml-3'
                                    : '',
                                )}
                              >
                                <button
                                  ref={(node) => {
                                    if (node) seatButtonRefs.current.set(seat.seatId, node);
                                    else seatButtonRefs.current.delete(seat.seatId);
                                  }}
                                  type="button"
                                  data-seat-id={seat.seatId}
                                  data-seat-tier={seat.seatType}
                                  data-seat-state={seatState}
                                  disabled={!selectable}
                                  aria-disabled={!selectable}
                                  aria-pressed={isSelected}
                                  aria-label={`Ghế ${seat.seatCode}, ${SEAT_TYPE_LABELS[seat.seatType] ?? seat.seatType}, ${displayPrice}, ${statusLabel}`}
                                  onFocus={(event) => handleSeatFocus(seat.seatId, event)}
                                  onClick={() => handleSeatClick(seat)}
                                  className={cn(
                                    'relative rounded-lg p-0 transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed',
                                    maxSeatsInRow <= 10
                                      ? '[&>span]:min-h-14 [&>span]:min-w-14 [&>span]:gap-1 [&>span]:rounded-lg [&>span]:px-1.5 [&>span]:text-sm sm:[&>span]:min-h-16 sm:[&>span]:min-w-16 xl:[&>span]:min-h-[4.5rem] xl:[&>span]:min-w-[4.5rem] [&>span_svg]:h-6 [&>span_svg]:w-6 xl:[&>span_svg]:h-7 xl:[&>span_svg]:w-7'
                                      : '[&>span]:min-h-13 [&>span]:min-w-13 [&>span]:gap-0.5 [&>span]:rounded-lg [&>span]:px-1.5 sm:[&>span]:min-h-14 sm:[&>span]:min-w-14 xl:[&>span]:min-h-16 xl:[&>span]:min-w-16 [&>span_svg]:h-5 [&>span_svg]:w-5 xl:[&>span_svg]:h-6 xl:[&>span_svg]:w-6',
                                    selectable ? 'cursor-pointer' : 'opacity-75',
                                    seat.seatType === 'COUPLE'
                                      ? 'bg-surface-elevated/40 ring-1 ring-dashed ring-border-interactive'
                                      : '',
                                    selectable && isHovered
                                      ? cn(
                                          'z-10 scale-[1.06]',
                                          !activePinnedSeatId &&
                                            'ring-2 ring-primary ring-offset-1 ring-offset-surface [&>span]:border-primary',
                                          !isSelected && '[&>span]:bg-surface-hover',
                                        )
                                      : '',
                                    !selectable && isHovered
                                      ? 'ring-1 ring-border-interactive ring-offset-1 ring-offset-surface'
                                      : '',
                                    !isHovered && isPovActive && !isSelected
                                      ? 'ring-2 ring-primary/60 ring-offset-1 ring-offset-surface'
                                      : '',
                                  )}
                                >
                                  <SeatIndicator
                                    state={seatState}
                                    code={seat.seatCode}
                                    tier={seat.seatType}
                                  />
                                </button>
                              </span>
                            );
                          });
                        })()}
                      </div>
                      <span
                        aria-hidden="true"
                        className="w-6 text-center text-sm font-bold text-muted-foreground"
                      >
                        {row.rowLabel}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          <ul
            aria-label="Chú giải trạng thái ghế"
            className="grid grid-cols-2 gap-x-4 gap-y-3 border-t border-border pt-4 sm:grid-cols-3"
          >
            {SEAT_LEGEND_STATES.map(([seatState, label]) => (
              <li
                key={seatState}
                className="inline-flex items-center gap-2 text-xs text-muted-foreground"
              >
                <span aria-hidden="true">
                  <SeatIndicator state={seatState} code="" />
                </span>
                <span>{label}</span>
              </li>
            ))}
          </ul>
        </section>

        <aside className="min-w-0 space-y-4">
          <SeatPovPreview
            seat={povSeat}
            maxCol={maxCol}
            maxRow={maxRow}
            seats={seats}
            selectedSeats={selectedSeats}
            movieTitle={showtime?.movieTitle || ''}
            movieImageUrl={movieArtworkUrl}
            isLockedToSelection={Boolean(activePinnedSeatId)}
            onSelectSeat={handleSelectPovSeat}
          />

          <Card aria-label="Tóm tắt chọn ghế" className="space-y-4 p-5">
            <div className="flex items-center justify-between border-b border-border pb-3">
              <h2 className="inline-flex items-center gap-2 text-base font-bold">
                <Armchair aria-hidden="true" size={18} />
                Ghế đã chọn
              </h2>
              <Badge>
                {effectiveSelectedSeatIds.length} / {MAX_SELECTED_SEATS}
              </Badge>
            </div>

            {selectedSeats.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Chưa chọn ghế nào. Ghế đôi sẽ được chọn đủ cả cặp.
              </p>
            ) : (
              <div className="space-y-2">
                <ul className="flex flex-wrap gap-2">
                  {selectedSeats.map((seat) => {
                    const isPovPinned = activePinnedSeatId === seat.seatId;
                    return (
                      <li key={seat.seatId}>
                        <button
                          type="button"
                          aria-pressed={isPovPinned}
                          onClick={() => handleSelectPovSeat(seat.seatId)}
                          className={`inline-flex items-center rounded-full border px-3 py-1 text-xs font-bold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus ${
                            isPovPinned
                              ? 'border-primary bg-primary/20 text-primary ring-1 ring-primary'
                              : 'border-border bg-surface-elevated text-foreground hover:border-border-interactive'
                          }`}
                        >
                          {seat.seatCode}
                        </button>
                      </li>
                    );
                  })}
                </ul>
                <p className="text-[11px] text-muted-foreground">
                  Góc nhìn 3D đang khóa theo ghế đã chọn · Bấm mã ghế để chuyển góc nhìn.
                </p>
              </div>
            )}

            <div className="tv4-seat-actions md:space-y-3">
              <dl className="min-w-0 text-sm md:border-t md:border-border md:pt-3">
                <div className="md:flex md:items-center md:justify-between">
                  <dt className="text-xs text-muted-foreground md:text-sm">
                    <span className="md:hidden">{selectedSeats.length} ghế · </span>Tạm tính vé
                  </dt>
                  <dd className="break-words font-bold text-foreground">
                    {formatVnd(seatSubtotalVnd)}
                  </dd>
                </div>
                {activeHold && !countdown.expired && (
                  <div className="mt-0.5 text-xs text-seat-current-hold md:hidden">
                    <dt className="inline">Còn </dt>
                    <dd className="inline tabular-nums">{countdown.label}</dd>
                  </div>
                )}
              </dl>
              {selectionMatchesHold ? (
                <Button
                  type="button"
                  className="min-h-11 w-full"
                  onClick={() => navigate('/checkout')}
                >
                  Tiếp tục thanh toán
                </Button>
              ) : (
                <Button
                  type="button"
                  className="min-h-11 w-full"
                  disabled={effectiveSelectedSeatIds.length === 0 || holdMutation.isPending}
                  onClick={() => {
                    if (effectiveSelectedSeatIds.length === 0) return;
                    holdMutation.mutate({
                      targetShowtimeId: showtimeId,
                      targetSeatIds: effectiveSelectedSeatIds,
                      replaceHoldId: activeHold?.holdId,
                      replaceHoldToken: activeHold?.holdToken,
                    });
                  }}
                >
                  <Lock aria-hidden="true" size={15} className="mr-1.5" />
                  {holdMutation.isPending
                    ? 'Đang giữ ghế…'
                    : activeHold
                      ? 'Cập nhật ghế giữ (7 phút)'
                      : 'Giữ ghế (7 phút)'}
                </Button>
              )}
            </div>

            {activeHold && (
              <Button
                type="button"
                variant="outline"
                className="min-h-11 w-full"
                disabled={releaseMutation.isPending}
                onClick={() =>
                  releaseMutation.mutate({
                    targetShowtimeId: showtimeId,
                    targetHoldId: activeHold.holdId,
                    targetHoldToken: activeHold.holdToken,
                  })
                }
              >
                {releaseMutation.isPending ? 'Đang hủy giữ…' : 'Hủy giữ ghế'}
              </Button>
            )}
          </Card>

          {state.notice && (
            <div
              role="alert"
              className="flex items-start justify-between gap-3 rounded-xl border border-warning-foreground bg-surface p-4 text-sm text-foreground"
            >
              <span className="min-w-0 break-words">{state.notice}</span>
              <button
                type="button"
                aria-label="Đóng thông báo"
                onClick={() => dispatch({ type: 'SET_NOTICE', notice: null })}
                className="shrink-0 text-muted-foreground hover:text-foreground"
              >
                <X aria-hidden="true" size={16} />
              </button>
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
