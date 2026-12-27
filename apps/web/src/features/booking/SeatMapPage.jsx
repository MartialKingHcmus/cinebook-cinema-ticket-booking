import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Armchair, Clock3, Lock, RefreshCw, X } from 'lucide-react';
import { useAuth } from '../../app/auth-context.js';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { Button } from '../../components/ui/button.jsx';
import { Badge, Card } from '../../components/ui/feedback.jsx';
import { SeatIndicator } from '../../components/ui/seat-indicator.jsx';
import { formatVietnamTime, formatVnd } from '../../lib/format.js';
import { cn } from '../../lib/utils.js';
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
  const etagRef = useRef(null);
  const cachedPayloadRef = useRef(null);
  const holdKeyRef = useRef(null);
  const mountedRef = useRef(true);
  const activeShowtimeIdRef = useRef(showtimeId);
  const [focusedSeatId, setFocusedSeatId] = useState(null);
  const [hoveredSeatId, setHoveredSeatId] = useState(null);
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
  const seatSubtotalVnd = useMemo(
    () => computeSeatSubtotal(effectiveSelectedSeatIds, seats),
    [seats, effectiveSelectedSeatIds],
  );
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

  function handleSeatClick(seat) {
    setFocusedSeatId(seat.seatId);
    const { nextIds, error } = toggleSeatSelection(
      effectiveSelectedSeatIds,
      seat,
      seats,
      heldSeatIdSet,
    );
    dispatch({ type: 'SET_SELECTED_SEATS', seatIds: nextIds, notice: error });
  }

  return (
    <div className="w-full space-y-6 xl:relative xl:left-1/2 xl:w-[min(90rem,calc(100vw-6rem))] xl:-translate-x-1/2">
      <header className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-5 md:flex-row md:items-center md:justify-between">
        <div className="space-y-1">
          <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
            Chọn ghế đặt vé
          </p>
          <h1 className="font-display text-2xl font-bold leading-[1.35] text-foreground md:text-3xl">
            {showtime?.movieTitle || 'Suất chiếu'}
          </h1>
          <p className="text-sm text-muted-foreground">
            {[
              showtime?.cinemaName,
              showtime?.roomName,
              showtime?.format,
              showtime?.startAt ? formatVietnamTime(showtime.startAt) : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {wsStatus === 'connected' && (
            <span
              data-testid="ws-availability-status"
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-elevated px-2.5 py-1.5 text-xs font-medium text-success-foreground"
            >
              <span aria-hidden="true" className="h-2 w-2 rounded-full bg-success-foreground" />
              Trực tiếp
            </span>
          )}
          {wsStatus === 'reconnecting' && (
            <span
              data-testid="ws-availability-status"
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-elevated px-2.5 py-1.5 text-xs font-medium text-warning-foreground"
            >
              <span aria-hidden="true" className="h-2 w-2 rounded-full bg-warning-foreground" />
              Đang kết nối lại · Đồng bộ 5 giây
            </span>
          )}
          {(wsStatus === 'disabled' || wsStatus === 'unavailable') && (
            <span
              data-testid="ws-availability-status"
              className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-elevated px-2.5 py-1.5 text-xs font-medium text-muted-foreground"
            >
              <span aria-hidden="true" className="h-2 w-2 rounded-full bg-muted-foreground" />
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

      {state.notice && (
        <div
          role="alert"
          className="flex items-start justify-between gap-3 rounded-lg border border-warning-foreground bg-surface p-4 text-sm text-foreground"
        >
          <span>{state.notice}</span>
          <button
            type="button"
            aria-label="Đóng thông báo"
            onClick={() => dispatch({ type: 'SET_NOTICE', notice: null })}
            className="text-muted-foreground hover:text-foreground"
          >
            <X aria-hidden="true" size={16} />
          </button>
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_24rem] xl:grid-cols-[minmax(0,1fr)_25rem]">
        <section
          aria-label="Sơ đồ ghế phòng chiếu"
          className="min-w-0 space-y-6 rounded-xl border border-border bg-surface p-5 md:p-6"
        >
          <div className="rounded-lg bg-cinematic-background px-4 py-4 text-center text-cinematic-foreground">
            <div
              aria-hidden="true"
              className="mx-auto mb-2.5 h-2 w-4/5 rounded-full bg-cinematic-action"
            />
            <span className="text-xs font-bold uppercase tracking-[0.22em]">Màn hình chiếu</span>
          </div>

          {rows.length === 0 ? (
            <EmptyState
              title="Chưa có sơ đồ ghế"
              description="Suất chiếu này chưa có ghế mở bán."
            />
          ) : (
            <div
              role="region"
              aria-label="Bản đồ ghế có thể cuộn ngang"
              tabIndex={0}
              className="max-w-full overflow-x-auto px-1 py-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
            >
              <div
                onMouseLeave={() => setHoveredSeatId(null)}
                className="mx-auto flex w-max min-w-full flex-col items-center gap-1.5 sm:gap-2"
              >
                {rows.map((row) => (
                  <div key={row.rowLabel} className="flex items-center gap-2">
                    <span
                      aria-hidden="true"
                      className="w-6 text-center text-sm font-bold text-muted-foreground"
                    >
                      {row.rowLabel}
                    </span>
                    <div className="flex items-center gap-1">
                      {row.seats.map((seat, colIdx) => {
                        const prevSeat = colIdx > 0 ? row.seats[colIdx - 1] : null;
                        const isAisleBreak =
                          row.seats.length >= 6 &&
                          colIdx === Math.floor(row.seats.length / 2) &&
                          !(
                            seat.seatType === 'COUPLE' &&
                            seat.seatGroupId &&
                            prevSeat?.seatGroupId === seat.seatGroupId
                          );
                        const isCurrentHold = heldSeatIdSet.has(seat.seatId);
                        const isSelected = selectedSeatIdSet.has(seat.seatId);
                        const selectable = isSeatSelectable(seat, heldSeatIdSet);
                        const isHovered =
                          hoveredSeatId === seat.seatId ||
                          (Boolean(hoveredSeatGroupId) && seat.seatGroupId === hoveredSeatGroupId);
                        const isPovActive = focusedSeat?.seatId === seat.seatId;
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
                            key={seat.seatId}
                            onMouseEnter={() => {
                              setHoveredSeatId(seat.seatId);
                              setFocusedSeatId(seat.seatId);
                            }}
                            className={cn('inline-flex', isAisleBreak ? 'ml-3 sm:ml-4' : '')}
                          >
                            <button
                              type="button"
                              disabled={!selectable}
                              aria-disabled={!selectable}
                              aria-pressed={isSelected}
                              aria-label={`Ghế ${seat.seatCode}, ${SEAT_TYPE_LABELS[seat.seatType] ?? seat.seatType}, ${displayPrice}, ${statusLabel}`}
                              onFocus={() => setFocusedSeatId(seat.seatId)}
                              onClick={() => handleSeatClick(seat)}
                              className={cn(
                                'relative rounded-small p-0 transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed',
                                '[&>span]:min-h-12 [&>span]:min-w-12 [&>span]:gap-0.5 [&>span]:px-1.5 sm:[&>span]:min-h-14 sm:[&>span]:min-w-14 [&>span_svg]:h-5 [&>span_svg]:w-5 xl:[&>span_svg]:h-6 xl:[&>span_svg]:w-6',
                                selectable ? 'cursor-pointer' : 'opacity-75',
                                seat.seatType === 'COUPLE'
                                  ? 'bg-surface-elevated/40 ring-1 ring-dashed ring-border-interactive'
                                  : '',
                                selectable && isHovered
                                  ? 'z-10 scale-[1.06] ring-2 ring-primary ring-offset-1 ring-offset-surface [&>span]:border-primary [&>span]:bg-surface-hover'
                                  : '',
                                !selectable && isHovered
                                  ? 'ring-1 ring-border-interactive ring-offset-1 ring-offset-surface'
                                  : '',
                                !isHovered && isPovActive && !isSelected
                                  ? 'ring-2 ring-primary/60 ring-offset-1 ring-offset-surface'
                                  : '',
                              )}
                            >
                              <SeatIndicator state={seatState} code={seat.seatCode} />
                            </button>
                          </span>
                        );
                      })}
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
            seat={focusedSeat}
            maxCol={maxCol}
            maxRow={maxRow}
            seats={seats}
            selectedSeats={selectedSeats}
            movieTitle={showtime?.movieTitle || ''}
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
              <ul className="flex flex-wrap gap-2">
                {selectedSeats.map((seat) => (
                  <li key={seat.seatId}>
                    <Badge>{seat.seatCode}</Badge>
                  </li>
                ))}
              </ul>
            )}

            <dl className="space-y-2 border-t border-border pt-3 text-sm">
              <div className="flex items-center justify-between">
                <dt className="text-muted-foreground">Tạm tính vé</dt>
                <dd className="font-bold text-foreground">{formatVnd(seatSubtotalVnd)}</dd>
              </div>
            </dl>

            <div className="space-y-2">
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
            </div>
          </Card>
        </aside>
      </div>
    </div>
  );
}
