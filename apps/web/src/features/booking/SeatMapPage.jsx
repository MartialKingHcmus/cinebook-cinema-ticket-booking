import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Armchair, Clock3, Eye, Lock, RefreshCw, X } from 'lucide-react';
import { useAuth } from '../../app/auth-context.js';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { Button } from '../../components/ui/button.jsx';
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
  computeSeatPovPreview,
  computeSeatSubtotal,
  formatCountdown,
  getBookingErrorMessage,
  groupSeatsByRow,
  isSeatSelectable,
  isValidUuid,
  toggleSeatSelection,
} from './booking.helpers.js';
import { useBooking } from './booking-context.js';

function SeatLegendItem({ swatchClass, label, symbol }) {
  return (
    <li className="inline-flex items-center gap-2 text-xs text-muted-foreground">
      <span
        aria-hidden="true"
        className={cn(
          'inline-flex h-5 w-5 items-center justify-center rounded border text-[10px] font-bold',
          swatchClass,
        )}
      >
        {symbol}
      </span>
      <span>{label}</span>
    </li>
  );
}

function getSeatVisualClasses(seat, { isSelected, isCurrentHold }) {
  if (isSelected) {
    return 'border-seat-selected bg-seat-selected text-seat-selected-foreground shadow-sm';
  }
  if (isCurrentHold) {
    return 'border-seat-current-hold bg-surface text-seat-current-hold ring-1 ring-seat-current-hold';
  }
  if (seat.physicalStatus !== 'ACTIVE') {
    return 'border-seat-blocked bg-disabled-background text-seat-blocked opacity-80';
  }
  if (seat.status === 'BOOKED') {
    return 'border-seat-booked bg-disabled-background text-seat-booked opacity-85';
  }
  if (seat.status === 'HELD') {
    return 'border-seat-held bg-surface-elevated text-seat-held';
  }
  return 'border-seat-available bg-surface text-seat-available hover:bg-surface-hover';
}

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
  const [showPov, setShowPov] = useState(true);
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
  const selectedSeatIdSet = useMemo(() => new Set(state.selectedSeatIds), [state.selectedSeatIds]);
  const rows = useMemo(() => groupSeatsByRow(seats), [seats]);
  const seatSubtotalVnd = useMemo(
    () => computeSeatSubtotal(state.selectedSeatIds, seats),
    [seats, state.selectedSeatIds],
  );
  const focusedSeat = useMemo(() => {
    if (focusedSeatId) {
      const found = seats.find((item) => item.seatId === focusedSeatId);
      if (found) return found;
    }
    if (state.selectedSeatIds.length > 0) {
      return seats.find((item) => item.seatId === state.selectedSeatIds[0]) ?? null;
    }
    return null;
  }, [focusedSeatId, seats, state.selectedSeatIds]);
  const povPreview = useMemo(() => computeSeatPovPreview(focusedSeat, seats), [focusedSeat, seats]);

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
    activeHold.seatIds.length === state.selectedSeatIds.length &&
    activeHold.seatIds.every((id) => selectedSeatIdSet.has(id));

  const selectedSeats = seats.filter((s) => selectedSeatIdSet.has(s.seatId));

  function handleSeatClick(seat) {
    setFocusedSeatId(seat.seatId);
    const { nextIds, error } = toggleSeatSelection(
      state.selectedSeatIds,
      seat,
      seats,
      heldSeatIdSet,
    );
    dispatch({ type: 'SET_SELECTED_SEATS', seatIds: nextIds, notice: error });
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6">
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

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <section
          aria-label="Sơ đồ ghế phòng chiếu"
          className="space-y-5 rounded-xl border border-border bg-surface p-4 md:p-6"
        >
          <div className="rounded-lg bg-cinematic-background px-4 py-3 text-center text-cinematic-foreground">
            <div
              aria-hidden="true"
              className="mx-auto mb-2 h-1.5 w-3/4 rounded-full bg-cinematic-action"
            />
            <span className="text-xs font-bold uppercase tracking-[0.2em]">Màn hình chiếu</span>
          </div>

          {rows.length === 0 ? (
            <EmptyState
              title="Chưa có sơ đồ ghế"
              description="Suất chiếu này chưa có ghế mở bán."
            />
          ) : (
            <div className="overflow-x-auto pb-2">
              <div className="mx-auto flex w-max min-w-full flex-col items-center gap-2">
                {rows.map((row) => (
                  <div key={row.rowLabel} className="flex items-center gap-2">
                    <span
                      aria-hidden="true"
                      className="w-6 text-center text-xs font-bold text-muted-foreground"
                    >
                      {row.rowLabel}
                    </span>
                    <div className="flex items-center gap-1.5">
                      {row.seats.map((seat) => {
                        const isCurrentHold = heldSeatIdSet.has(seat.seatId);
                        const isSelected = selectedSeatIdSet.has(seat.seatId);
                        const selectable = isSeatSelectable(seat, heldSeatIdSet);
                        const statusLabel = isSelected
                          ? SEAT_STATUS_LABELS.SELECTED
                          : isCurrentHold
                            ? SEAT_STATUS_LABELS.CURRENT_HOLD
                            : seat.physicalStatus !== 'ACTIVE'
                              ? SEAT_STATUS_LABELS.BLOCKED
                              : (SEAT_STATUS_LABELS[seat.status] ?? seat.status);
                        const displayPrice =
                          seat.seatType === 'COUPLE' && Number.isInteger(seat.groupPriceVnd)
                            ? `${formatVnd(seat.groupPriceVnd)}/cặp`
                            : formatVnd(seat.priceVnd ?? 0);

                        return (
                          <button
                            key={seat.seatId}
                            type="button"
                            disabled={!selectable}
                            aria-disabled={!selectable}
                            aria-pressed={isSelected}
                            aria-label={`Ghế ${seat.seatCode}, ${SEAT_TYPE_LABELS[seat.seatType] ?? seat.seatType}, ${displayPrice}, ${statusLabel}`}
                            onFocus={() => setFocusedSeatId(seat.seatId)}
                            onMouseEnter={() => setFocusedSeatId(seat.seatId)}
                            onClick={() => handleSeatClick(seat)}
                            className={cn(
                              'flex h-10 min-w-10 flex-col items-center justify-center rounded border px-1 text-[11px] font-bold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed',
                              seat.seatType === 'COUPLE' ? 'min-w-12 border-dashed' : '',
                              getSeatVisualClasses(seat, { isSelected, isCurrentHold }),
                            )}
                          >
                            <span>{seat.seatCode}</span>
                          </button>
                        );
                      })}
                    </div>
                    <span
                      aria-hidden="true"
                      className="w-6 text-center text-xs font-bold text-muted-foreground"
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
            className="flex flex-wrap items-center justify-center gap-x-4 gap-y-2 border-t border-border pt-4"
          >
            <SeatLegendItem
              swatchClass="border-seat-available bg-surface text-seat-available"
              label={SEAT_STATUS_LABELS.AVAILABLE}
              symbol="A"
            />
            <SeatLegendItem
              swatchClass="border-seat-selected bg-seat-selected text-seat-selected-foreground"
              label={SEAT_STATUS_LABELS.SELECTED}
              symbol="✓"
            />
            <SeatLegendItem
              swatchClass="border-seat-current-hold bg-surface text-seat-current-hold"
              label={SEAT_STATUS_LABELS.CURRENT_HOLD}
              symbol="★"
            />
            <SeatLegendItem
              swatchClass="border-seat-held bg-surface-elevated text-seat-held"
              label={SEAT_STATUS_LABELS.HELD}
              symbol="H"
            />
            <SeatLegendItem
              swatchClass="border-seat-booked bg-disabled-background text-seat-booked"
              label={SEAT_STATUS_LABELS.BOOKED}
              symbol="×"
            />
            <SeatLegendItem
              swatchClass="border-seat-blocked bg-disabled-background text-seat-blocked"
              label={SEAT_STATUS_LABELS.BLOCKED}
              symbol="!"
            />
          </ul>
        </section>

        <aside className="space-y-4">
          <section className="rounded-xl border border-border bg-surface p-4">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h2 className="inline-flex items-center gap-2 text-sm font-bold text-foreground">
                <Eye aria-hidden="true" size={16} />
                Góc nhìn mô phỏng
              </h2>
              <button
                type="button"
                onClick={() => setShowPov((prev) => !prev)}
                className="text-xs font-bold text-primary underline"
              >
                {showPov ? 'Ẩn' : 'Hiện'}
              </button>
            </div>
            {showPov && (
              <div className="overflow-hidden rounded-lg bg-cinematic-background p-4 text-center text-cinematic-foreground">
                {focusedSeat && povPreview ? (
                  <div className="space-y-3">
                    <div className="flex h-20 items-center justify-center">
                      <div
                        className="flex h-12 w-4/5 items-center justify-center rounded border-2 border-cinematic-action bg-surface-elevated/10 text-xs font-bold tracking-widest uppercase transition-transform duration-200"
                        style={{
                          transform: `perspective(220px) translateX(${povPreview.translateX}px) skewY(${povPreview.skewY}deg) scale(${povPreview.scale})`,
                        }}
                      >
                        {showtime?.format || 'SCREEN'}
                      </div>
                    </div>
                    <p className="text-base font-bold text-cinematic-action">
                      {focusedSeat.seatCode} ·{' '}
                      {SEAT_TYPE_LABELS[focusedSeat.seatType] ?? focusedSeat.seatType}
                    </p>
                    <p className="text-xs text-cinematic-foreground/80">
                      {povPreview.vantageLabel}
                    </p>
                  </div>
                ) : (
                  <p className="py-5 text-xs text-cinematic-foreground/80">
                    Di chuột hoặc chọn một ghế để xem hướng nhìn tới màn chiếu.
                  </p>
                )}
              </div>
            )}
          </section>

          <section
            aria-label="Tóm tắt chọn ghế"
            className="space-y-4 rounded-xl border border-border bg-surface p-5"
          >
            <div className="flex items-center justify-between border-b border-border pb-3">
              <h2 className="inline-flex items-center gap-2 text-base font-bold">
                <Armchair aria-hidden="true" size={18} />
                Ghế đã chọn
              </h2>
              <span className="text-xs font-bold text-muted-foreground">
                {state.selectedSeatIds.length} / {MAX_SELECTED_SEATS}
              </span>
            </div>

            {selectedSeats.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Chưa chọn ghế nào. Ghế đôi sẽ được chọn đủ cả cặp.
              </p>
            ) : (
              <ul className="flex flex-wrap gap-2">
                {selectedSeats.map((seat) => (
                  <li
                    key={seat.seatId}
                    className="rounded border border-seat-selected bg-surface-elevated px-2.5 py-1 text-xs font-bold text-foreground"
                  >
                    {seat.seatCode}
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
                  disabled={state.selectedSeatIds.length === 0 || holdMutation.isPending}
                  onClick={() =>
                    holdMutation.mutate({
                      targetShowtimeId: showtimeId,
                      targetSeatIds: state.selectedSeatIds,
                      replaceHoldId: activeHold?.holdId,
                      replaceHoldToken: activeHold?.holdToken,
                    })
                  }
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
          </section>
        </aside>
      </div>
    </div>
  );
}
