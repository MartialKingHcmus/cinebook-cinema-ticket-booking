import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { Button } from '../../components/ui/button.jsx';
import { getRoomSeats, replaceRoomSeats, seatLayoutQueryKeys } from './seat-layout.api.js';
import {
  buildDefaultSeatGrid,
  pairCoupleSeats,
  setSingleSeatType,
  toggleSeatStatusAtomic,
} from './seat-layout.helpers.js';

const TOOLS = [
  { id: 'NORMAL', label: 'Ghế thường' },
  { id: 'VIP', label: 'Ghế VIP' },
  { id: 'COUPLE_PAIR', label: 'Ghép cặp đôi' },
  { id: 'TOGGLE_BLOCK', label: 'Khóa / Mở ghế' },
];

function seatStyle(seat, isAnchor) {
  if (isAnchor) return 'border-primary bg-seat-selected text-white';
  if (seat.status === 'INACTIVE') return 'border-destructive bg-seat-blocked text-white opacity-80';
  if (seat.seatTypeCode === 'COUPLE') return 'border-primary bg-primary/15 text-foreground';
  if (seat.seatTypeCode === 'VIP') return 'border-amber-500 bg-amber-100 text-foreground';
  return 'border-border bg-seat-available text-foreground';
}

export function SeatLayoutEditorPage({ roomId, accessToken } = {}) {
  const queryClient = useQueryClient();
  const [tool, setTool] = useState('NORMAL');
  const [draftState, setDraftState] = useState(null);
  const [anchorState, setAnchorState] = useState(null);
  const [feedback, setFeedback] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  const draft = draftState?.roomId === roomId ? draftState.layout : null;
  const coupleAnchor = anchorState?.roomId === roomId ? anchorState.seat : null;
  const setDraft = (layout) => setDraftState(layout ? { roomId, layout } : null);
  const setCoupleAnchor = (seat) => setAnchorState(seat ? { roomId, seat } : null);

  const layoutQuery = useQuery({
    queryKey: seatLayoutQueryKeys.room(roomId, accessToken),
    queryFn: () => getRoomSeats(roomId, accessToken),
    enabled: Boolean(roomId),
  });

  const serverLayout = layoutQuery.data?.data;
  const activeLayout = draft ?? serverLayout;

  const saveMutation = useMutation({
    mutationFn: (payload) => replaceRoomSeats(roomId, payload, accessToken),
    onSuccess: () => {
      setDraft(null);
      setCoupleAnchor(null);
      setErrorMessage('');
      setFeedback('Đã lưu sơ đồ ghế thành công.');
      queryClient.invalidateQueries({ queryKey: seatLayoutQueryKeys.room(roomId, accessToken) });
    },
    onError: (err) => {
      setFeedback('');
      setErrorMessage(err.message);
    },
  });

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

  function handleSeatClick(seat) {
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

  function handleGenerateGrid(rows, cols) {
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
    <section className="space-y-5 rounded-xl border border-border bg-surface p-5">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-xl font-bold text-foreground">
            Trình chỉnh sửa sơ đồ ghế{' '}
            <span className="text-sm font-normal text-muted">
              (Phiên bản v{serverLayout?.layoutVersion ?? 1})
            </span>
          </h2>
          <p className="text-sm text-muted">
            Lưới hiện tại: {totalRows} hàng × {totalCols} cột ({seats.length} ghế).
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" onClick={() => handleGenerateGrid(4, 6)}>
            Tạo lưới mẫu 4×6
          </Button>
          <Button
            type="button"
            disabled={saveMutation.isPending || !activeLayout}
            onClick={() =>
              saveMutation.mutate({
                totalRows,
                totalCols,
                seats,
              })
            }
          >
            {saveMutation.isPending ? 'Đang lưu…' : 'Lưu sơ đồ ghế'}
          </Button>
        </div>
      </header>

      <div className="flex flex-wrap gap-2" role="toolbar" aria-label="Công cụ chỉnh sửa ghế">
        {TOOLS.map((t) => (
          <Button
            key={t.id}
            type="button"
            variant={tool === t.id ? 'default' : 'outline'}
            onClick={() => {
              setTool(t.id);
              setCoupleAnchor(null);
            }}
          >
            {t.label}
          </Button>
        ))}
      </div>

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
          className="rounded-lg border border-border bg-seat-available p-3 text-sm"
        >
          {feedback}
        </p>
      )}

      {seats.length === 0 ? (
        <EmptyState
          title="Phòng chưa có ghế"
          description="Bấm 'Tạo lưới mẫu 4×6' để khởi tạo nhanh sơ đồ ghế."
        />
      ) : (
        <div className="overflow-x-auto">
          <div
            className="mx-auto mb-3 max-w-md rounded bg-background py-1 text-center text-xs font-semibold uppercase tracking-wider text-muted"
            aria-hidden="true"
          >
            Màn hình chiếu
          </div>
          <div
            className="grid gap-2"
            style={{ gridTemplateColumns: `repeat(${Math.max(totalCols, 1)}, minmax(52px, 1fr))` }}
          >
            {seats.map((seat) => {
              const isAnchor =
                coupleAnchor?.positionX === seat.positionX &&
                coupleAnchor?.positionY === seat.positionY;
              return (
                <button
                  key={`${seat.positionY}-${seat.positionX}-${seat.seatCode}`}
                  type="button"
                  aria-label={`Ghế ${seat.seatCode} - ${seat.seatTypeCode} - ${seat.status}`}
                  className={`rounded-md border px-2 py-2 text-xs font-semibold transition ${seatStyle(seat, isAnchor)}`}
                  style={{ gridColumn: seat.positionX + 1, gridRow: seat.positionY + 1 }}
                  onClick={() => handleSeatClick(seat)}
                >
                  <div>{seat.seatCode}</div>
                  <div className="text-[10px] font-normal opacity-80">{seat.seatTypeCode}</div>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
