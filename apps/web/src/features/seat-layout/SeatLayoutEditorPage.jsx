import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { Button } from '../../components/ui/button.jsx';
import { Card } from '../../components/ui/feedback.jsx';
import { Input } from '../../components/ui/fields.jsx';
import { getRoomSeats, replaceRoomSeats, seatLayoutQueryKeys } from './seat-layout.api.js';
import {
  addSeatAt,
  buildDefaultSeatGrid,
  pairCoupleSeats,
  removeSeatAt,
  resizeSeatGrid,
  setSingleSeatType,
  toggleSeatStatusAtomic,
} from './seat-layout.helpers.js';

const TOOLS = [
  { id: 'NORMAL', label: 'Ghế thường' },
  { id: 'VIP', label: 'Ghế VIP' },
  { id: 'COUPLE_PAIR', label: 'Ghép cặp đôi' },
  { id: 'TOGGLE_BLOCK', label: 'Khóa / Mở ghế' },
  { id: 'ADD', label: 'Thêm ghế' },
  { id: 'REMOVE', label: 'Xóa ghế' },
];

function seatStyle(seat, isAnchor) {
  if (isAnchor) {
    return 'border-2 border-dashed border-seat-selected-foreground bg-seat-selected text-seat-selected-foreground ring-2 ring-focus';
  }
  if (seat.status === 'INACTIVE') {
    return 'border-2 border-dashed border-seat-blocked bg-surface text-seat-blocked';
  }
  if (seat.seatTypeCode === 'COUPLE') return 'border-2 border-primary bg-surface text-foreground';
  if (seat.seatTypeCode === 'VIP') {
    return 'border-4 border-double border-primary bg-surface text-foreground';
  }
  return 'border border-seat-available bg-surface text-seat-available';
}

function seatLayoutErrorMessage(error) {
  if (error?.code === 'SEAT_IN_USE') {
    return 'Không thể lưu thay đổi vì sơ đồ ghế đang được suất chiếu hoặc dữ liệu đặt chỗ tham chiếu (SEAT_IN_USE).';
  }
  return error?.message || 'Không thể lưu sơ đồ ghế. Vui lòng thử lại.';
}

export function SeatLayoutEditorPage({ roomId, accessToken } = {}) {
  const queryClient = useQueryClient();
  const activeRoomIdRef = useRef(roomId);
  activeRoomIdRef.current = roomId;

  const [tool, setTool] = useState('NORMAL');
  const [draftState, setDraftState] = useState(null);
  const [anchorState, setAnchorState] = useState(null);
  const [feedbackState, setFeedbackState] = useState(null);
  const [errorState, setErrorState] = useState(null);
  const [dimensionsState, setDimensionsState] = useState(null);

  const currentDraft = draftState?.roomId === roomId ? draftState : null;
  const draft = currentDraft?.layout ?? null;
  const coupleAnchor = anchorState?.roomId === roomId ? anchorState.seat : null;
  const feedback = feedbackState?.roomId === roomId ? feedbackState.message : '';
  const errorMessage = errorState?.roomId === roomId ? errorState.message : '';

  const setDraft = (layout) =>
    setDraftState((prev) =>
      layout
        ? {
            roomId,
            version: prev?.roomId === roomId ? prev.version + 1 : 1,
            layout,
          }
        : null,
    );
  const setCoupleAnchor = (seat) => setAnchorState(seat ? { roomId, seat } : null);
  const setFeedback = (message) => setFeedbackState(message ? { roomId, message } : null);
  const setErrorMessage = (message) => setErrorState(message ? { roomId, message } : null);

  const layoutQuery = useQuery({
    queryKey: seatLayoutQueryKeys.room(roomId, accessToken),
    queryFn: () => getRoomSeats(roomId, accessToken),
    enabled: Boolean(roomId),
  });

  const serverLayout = layoutQuery.data?.data;
  const activeLayout = draft ?? serverLayout;
  const gridDimensions =
    dimensionsState?.roomId === roomId
      ? dimensionsState
      : {
          roomId,
          rows: activeLayout?.totalRows || 4,
          cols: activeLayout?.totalCols || 6,
        };

  const saveMutation = useMutation({
    mutationFn: ({ targetRoomId, payload }) => replaceRoomSeats(targetRoomId, payload, accessToken),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({
        queryKey: seatLayoutQueryKeys.room(variables.targetRoomId, accessToken),
      });
      setDraftState((prev) => {
        if (prev?.roomId === variables.targetRoomId && prev.version === variables.expectedVersion) {
          return null;
        }
        return prev;
      });
      if (activeRoomIdRef.current !== variables.targetRoomId) {
        return;
      }
      setAnchorState((prev) => (prev?.roomId === variables.targetRoomId ? null : prev));
      setErrorState((prev) => (prev?.roomId === variables.targetRoomId ? null : prev));
      setFeedbackState({
        roomId: variables.targetRoomId,
        message: 'Đã lưu sơ đồ ghế thành công.',
      });
    },
    onError: (err, variables) => {
      if (activeRoomIdRef.current !== variables.targetRoomId) {
        return;
      }
      setFeedbackState((prev) => (prev?.roomId === variables.targetRoomId ? null : prev));
      setErrorState({ roomId: variables.targetRoomId, message: seatLayoutErrorMessage(err) });
    },
  });

  const isSavingCurrentRoom =
    saveMutation.isPending && saveMutation.variables?.targetRoomId === roomId;

  if (!roomId) {
    return (
      <EmptyState
        title="Chưa chọn phòng chiếu"
        description="Vui lòng chọn phòng chiếu để mở trình chỉnh sửa sơ đồ ghế."
      />
    );
  }

  if (layoutQuery.isLoading) return <LoadingState label="Đang tải sơ đồ ghế…" />;
  if (layoutQuery.isError) {
    return <ErrorState message={layoutQuery.error.message} onRetry={() => layoutQuery.refetch()} />;
  }

  const totalRows = activeLayout?.totalRows ?? 0;
  const totalCols = activeLayout?.totalCols ?? 0;
  const seats = activeLayout?.seats ?? [];
  const seatsByPosition = new Map(
    seats.map((seat) => [`${seat.positionY}:${seat.positionX}`, seat]),
  );

  function handleSeatClick(seat) {
    if (isSavingCurrentRoom) return;
    setErrorMessage('');
    setFeedback('');

    if (tool === 'TOGGLE_BLOCK') {
      setCoupleAnchor(null);
      setDraft({
        totalRows,
        totalCols,
        seats: toggleSeatStatusAtomic(seats, seat),
      });
      return;
    }

    if (tool === 'NORMAL' || tool === 'VIP') {
      setCoupleAnchor(null);
      setDraft({
        totalRows,
        totalCols,
        seats: setSingleSeatType(seats, seat, tool),
      });
      return;
    }

    if (tool === 'COUPLE_PAIR') {
      if (!coupleAnchor) {
        setCoupleAnchor(seat);
        return;
      }
      if (coupleAnchor.positionX === seat.positionX && coupleAnchor.positionY === seat.positionY) {
        setCoupleAnchor(null);
        return;
      }
      try {
        const groupId = crypto.randomUUID();
        const nextSeats = pairCoupleSeats(seats, coupleAnchor, seat, groupId);
        setDraft({ totalRows, totalCols, seats: nextSeats });
        setCoupleAnchor(null);
      } catch (err) {
        setErrorMessage(err.message);
        setCoupleAnchor(null);
      }
    }
  }

  function handleGridCellClick(positionX, positionY, seat) {
    if (isSavingCurrentRoom) return;
    setErrorMessage('');
    setFeedback('');

    if (tool === 'ADD' && !seat) {
      try {
        setDraft({ totalRows, totalCols, seats: addSeatAt(seats, positionX, positionY) });
      } catch (err) {
        setErrorMessage(err.message);
      }
      return;
    }

    if (tool === 'REMOVE' && seat) {
      setCoupleAnchor(null);
      setDraft({ totalRows, totalCols, seats: removeSeatAt(seats, seat) });
      return;
    }

    if (seat && tool !== 'ADD' && tool !== 'REMOVE') handleSeatClick(seat);
  }

  function handleResizeGrid() {
    if (isSavingCurrentRoom) return;
    setErrorMessage('');
    setFeedback('');
    setCoupleAnchor(null);
    try {
      const resized = resizeSeatGrid(
        seats,
        Number(gridDimensions.rows),
        Number(gridDimensions.cols),
      );
      setDraft(resized);
    } catch (err) {
      setErrorMessage(err.message);
    }
  }

  function handleGenerateGrid(rows, cols) {
    if (isSavingCurrentRoom) return;
    setErrorMessage('');
    setFeedback('');
    setCoupleAnchor(null);
    setDraft({
      totalRows: rows,
      totalCols: cols,
      seats: buildDefaultSeatGrid(rows, cols),
    });
  }

  return (
    <Card className="min-w-0 space-y-5 p-5">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-heading-sm font-bold text-foreground">
            Trình chỉnh sửa sơ đồ ghế{' '}
            <span className="text-small font-normal tabular-nums text-muted-foreground">
              (Phiên bản v{serverLayout?.layoutVersion ?? 1})
            </span>
          </h2>
          <p className="text-small tabular-nums text-muted-foreground">
            Lưới hiện tại: {totalRows} hàng × {totalCols} cột ({seats.length} ghế).
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={isSavingCurrentRoom || seats.length > 0}
            onClick={() => handleGenerateGrid(4, 6)}
          >
            Tạo lưới mẫu 4×6
          </Button>
          <Button
            type="button"
            loading={isSavingCurrentRoom}
            disabled={!activeLayout}
            onClick={() =>
              saveMutation.mutate({
                targetRoomId: roomId,
                expectedVersion: currentDraft?.version ?? 0,
                payload: {
                  totalRows,
                  totalCols,
                  seats,
                },
              })
            }
          >
            {isSavingCurrentRoom ? 'Đang lưu…' : 'Lưu sơ đồ ghế'}
          </Button>
        </div>
      </header>

      <div className="flex flex-wrap gap-2" role="toolbar" aria-label="Công cụ chỉnh sửa ghế">
        {TOOLS.map((t) => (
          <Button
            key={t.id}
            type="button"
            variant={tool === t.id ? 'default' : 'outline'}
            disabled={isSavingCurrentRoom}
            onClick={() => {
              setTool(t.id);
              setCoupleAnchor(null);
            }}
          >
            {t.label}
          </Button>
        ))}
      </div>

      <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[minmax(8rem,1fr)_minmax(8rem,1fr)_auto]">
        <Input
          id="seat-layout-rows"
          label="Số hàng"
          type="number"
          min={1}
          max={50}
          value={gridDimensions.rows}
          onChange={(event) =>
            setDimensionsState({ ...gridDimensions, rows: Number(event.target.value) })
          }
        />
        <Input
          id="seat-layout-columns"
          label="Số cột"
          type="number"
          min={1}
          max={50}
          value={gridDimensions.cols}
          onChange={(event) =>
            setDimensionsState({ ...gridDimensions, cols: Number(event.target.value) })
          }
        />
        <Button
          type="button"
          variant="outline"
          disabled={isSavingCurrentRoom}
          onClick={handleResizeGrid}
        >
          Áp dụng kích thước
        </Button>
      </div>

      {(tool === 'ADD' || tool === 'REMOVE') && (
        <p className="text-small text-muted-foreground" aria-live="polite">
          {tool === 'ADD'
            ? 'Chọn một ô trống để thêm ghế mới.'
            : 'Chọn ghế để xóa. Ghế đôi sẽ được xóa theo cặp.'}
        </p>
      )}

      {coupleAnchor && (
        <p className="text-xs font-medium text-primary">
          Đã chọn ghế đầu tiên <strong>{coupleAnchor.seatCode}</strong> — hãy chọn ghế liền kề cùng
          hàng để ghép cặp đôi.
        </p>
      )}

      {errorMessage && (
        <div
          role="alert"
          className="rounded-lg border border-destructive bg-surface p-3 text-sm text-destructive"
        >
          {errorMessage}
        </div>
      )}

      {feedback && (
        <p
          aria-live="polite"
          className="rounded-lg border border-success-foreground bg-surface p-3 text-sm text-success-foreground"
        >
          {feedback}
        </p>
      )}

      {totalRows === 0 || totalCols === 0 ? (
        <EmptyState
          title="Phòng chưa có ghế"
          description="Bấm 'Tạo lưới mẫu 4×6' để khởi tạo nhanh sơ đồ ghế."
        />
      ) : (
        <div
          role="region"
          aria-label="Lưới sơ đồ ghế"
          tabIndex={0}
          className="max-w-full overflow-x-auto rounded-control focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
        >
          <div
            className="mx-auto mb-3 max-w-md rounded-small bg-background py-1 text-center text-metadata font-semibold uppercase tracking-wider text-muted-foreground"
            aria-hidden="true"
          >
            Màn hình chiếu
          </div>
          <div
            className="grid gap-2"
            style={{ gridTemplateColumns: `repeat(${Math.max(totalCols, 1)}, minmax(52px, 1fr))` }}
          >
            {Array.from({ length: totalRows * totalCols }, (_, index) => {
              const positionY = Math.floor(index / totalCols);
              const positionX = index % totalCols;
              const seat = seatsByPosition.get(`${positionY}:${positionX}`);
              if (!seat) {
                return (
                  <button
                    key={`empty-${positionY}-${positionX}`}
                    type="button"
                    disabled={isSavingCurrentRoom || tool !== 'ADD'}
                    aria-label={`Ô trống hàng ${positionY + 1}, cột ${positionX + 1}${tool === 'ADD' ? ' — Thêm ghế' : ''}`}
                    className="min-h-11 min-w-11 rounded-control border border-dashed border-border-interactive bg-surface px-2 py-2 text-metadata font-medium text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed disabled:opacity-60"
                    style={{ gridColumn: positionX + 1, gridRow: positionY + 1 }}
                    onClick={() => handleGridCellClick(positionX, positionY, null)}
                  >
                    {tool === 'ADD' ? '+ Thêm' : 'Trống'}
                  </button>
                );
              }

              const isAnchor =
                coupleAnchor?.positionX === seat.positionX &&
                coupleAnchor?.positionY === seat.positionY;
              return (
                <button
                  key={`${seat.positionY}-${seat.positionX}-${seat.id ?? seat.seatCode}`}
                  type="button"
                  disabled={isSavingCurrentRoom}
                  aria-pressed={isAnchor}
                  aria-label={`Ghế ${seat.seatCode} - ${seat.seatTypeCode} - ${seat.status}${isAnchor ? ' - Đang chọn' : ''}`}
                  className={`min-h-11 min-w-11 rounded-control px-2 py-2 text-metadata font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed disabled:border-border-interactive disabled:bg-disabled-background disabled:text-disabled-foreground ${seatStyle(seat, isAnchor)}`}
                  style={{ gridColumn: seat.positionX + 1, gridRow: seat.positionY + 1 }}
                  onClick={() => handleGridCellClick(positionX, positionY, seat)}
                >
                  <div className={seat.status === 'INACTIVE' ? 'line-through' : ''}>
                    {seat.seatCode}
                  </div>
                  <div className="text-[10px] font-normal">
                    {isAnchor
                      ? 'Đang chọn'
                      : seat.status === 'INACTIVE'
                        ? 'KHÓA'
                        : seat.seatTypeCode}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </Card>
  );
}
