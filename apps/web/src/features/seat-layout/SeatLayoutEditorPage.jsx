import { useEffect, useRef, useState } from 'react';
import {
  Armchair,
  Sofa,
  LockKeyhole,
  Plus,
  Trash2,
  ZoomIn,
  ZoomOut,
  MousePointer2,
  Ellipsis,
  ArrowLeft,
  Undo2,
  Redo2,
  GripVertical,
} from 'lucide-react';
import { SeatPropertiesDialog } from './SeatPropertiesDialog.jsx';
import {
  allCells,
  cellArea,
  inArea,
  paintSeatArea,
  expandSingleCouple,
  previewCoupleArea,
  relabelSeatLayout,
  sameSeatLayout,
} from './designer-layout.js';
import { useSeatDrag } from './useSeatDrag.js';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { Button } from '../../components/ui/button.jsx';
import { SeatGlyph } from '../../components/ui/seat-glyph.jsx';
import { RoomDimensionField } from './RoomDimensionField.jsx';
import { getRoomSeats, replaceRoomSeats, seatLayoutQueryKeys } from './seat-layout.api.js';
import {
  addSeatAt,
  buildDefaultSeatGrid,
  pairCoupleSeats,
  removeSeatAt,
  resizeSeatGrid,
  rowIndexToLabel,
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

const DESIGNER_TOOLS = [
  {
    id: 'SELECT',
    label: 'Chọn',
    hint: 'Bấm để sửa thông tin ghế. Kéo chọn nhiều ô hoặc bấm tên hàng, số cột.',
  },
  {
    id: 'NORMAL',
    label: 'Ghế thường',
    hint: 'Bấm hoặc kéo để đặt ghế thường. Ghế đôi được tách thành hai ghế.',
  },
  {
    id: 'VIP',
    label: 'Ghế VIP',
    hint: 'Bấm hoặc kéo để đặt ghế VIP. Ghế đôi được tách thành hai ghế.',
  },
  {
    id: 'COUPLE_PAIR',
    label: 'Ghế đôi',
    hint: 'Bấm để ghép với ô bên phải, hoặc kéo qua số cột chẵn để ghép nhiều cặp.',
  },
  { id: 'REMOVE', label: 'Lối đi', hint: 'Bấm hoặc kéo để bỏ ghế và tạo lối đi.' },
  {
    id: 'TOGGLE_BLOCK',
    label: 'Tạm ngưng',
    hint: 'Bấm hoặc kéo để tạm ngưng hoặc mở lại ghế; cặp đôi thay đổi cùng nhau.',
  },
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

export function SeatLayoutEditorPage({
  roomId,
  accessToken,
  onEditStateChange,
  onSaved,
  designer = false,
  roomName,
  roomStatus,
  screenType,
  onClose,
  onEditRoomInfo,
} = {}) {
  const queryClient = useQueryClient();
  const activeRoomIdRef = useRef(roomId);
  activeRoomIdRef.current = roomId;

  const [tool, setTool] = useState(designer ? 'SELECT' : 'NORMAL');
  const [zoom, setZoom] = useState(100);
  const [fit, setFit] = useState(false);
  const [selection, setSelection] = useState(null);
  const [editingSeat, setEditingSeat] = useState(null);
  const [more, setMore] = useState(false);
  const canvasRef = useRef(null);
  const moreRef = useRef(null);
  const designerRef = useRef(null);
  const shortcutRef = useRef(null);
  const saveActionRef = useRef(null);
  const [focusCell, setFocusCell] = useState({ row: 0, col: 0 });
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
    setDraftState((prev) => {
      const current = prev?.roomId === roomId ? prev : null;
      if (!layout) return null;
      const old = current?.layout ?? serverLayout;
      if (sameSeatLayout(old, layout)) return current;
      const history = [...(current?.history?.slice(0, current.index + 1) ?? [serverLayout]), layout]
        .filter(Boolean)
        .slice(-41);
      return {
        roomId,
        version: (current?.version ?? 0) + 1,
        layout,
        history,
        index: history.length - 1,
      };
    });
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
      setDimensionsState((prev) => (prev?.roomId === variables.targetRoomId ? null : prev));
      onSaved?.();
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

  const dimensionsChanged =
    dimensionsState?.roomId === roomId &&
    (dimensionsState.rows !== (activeLayout?.totalRows ?? 0) ||
      dimensionsState.cols !== (activeLayout?.totalCols ?? 0));
  const dirty = Boolean(
    (currentDraft && !sameSeatLayout(currentDraft.layout, serverLayout)) ||
    coupleAnchor ||
    dimensionsChanged,
  );
  const drag = useSeatDrag({
    enabled: designer && !isSavingCurrentRoom && Boolean(activeLayout),
    tool,
    fit,
    onArea: applyArea,
    onEdit: editCell,
  });
  useEffect(() => {
    function closeOther(event) {
      if (!moreRef.current?.contains(event.target)) setMore(false);
    }
    if (!more) return;
    document.addEventListener('pointerdown', closeOther);
    return () => document.removeEventListener('pointerdown', closeOther);
  }, [more]);
  useEffect(() => {
    onEditStateChange?.({ dirty, saving: isSavingCurrentRoom });
  }, [dirty, isSavingCurrentRoom, onEditStateChange]);

  useEffect(() => {
    if (
      !designer ||
      !fit ||
      !activeLayout?.totalRows ||
      !activeLayout?.totalCols ||
      !canvasRef.current
    )
      return;
    const canvas = canvasRef.current;
    const resize = () => {
      const ratio = Math.min(
        (canvas.clientWidth - 28) / (activeLayout.totalCols * 70 + 44),
        (canvas.clientHeight - 100) / (activeLayout.totalRows * 64 + 32),
      );
      setZoom(Math.max(3, Math.min(115, Math.floor(ratio * 100))));
    };
    resize();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [designer, fit, activeLayout?.totalRows, activeLayout?.totalCols]);

  shortcutRef.current = shortcuts;
  saveActionRef.current = saveLayout;
  useEffect(() => {
    if (!designer) return;
    function handleShortcut(event) {
      if (
        event.defaultPrevented ||
        (event.target.closest?.('dialog') &&
          event.target.closest('dialog') !== designerRef.current?.closest('dialog'))
      )
        return;
      if (event.ctrlKey || event.metaKey) shortcutRef.current?.(event);
    }
    document.addEventListener('keydown', handleShortcut);
    return () => document.removeEventListener('keydown', handleShortcut);
  }, [designer]);

  if (!roomId) {
    return (
      <EmptyState
        title="Chưa chọn phòng chiếu"
        description="Vui lòng chọn phòng chiếu để mở trình chỉnh sửa sơ đồ ghế."
      />
    );
  }

  if (layoutQuery.isLoading || layoutQuery.isError) {
    const content = layoutQuery.isLoading ? (
      <LoadingState label="Đang tải sơ đồ ghế…" />
    ) : (
      <ErrorState message={layoutQuery.error.message} onRetry={() => layoutQuery.refetch()} />
    );
    return designer ? (
      <div className="space-y-4 p-4">
        {onClose && (
          <Button type="button" variant="ghost" aria-label="Đóng" onClick={onClose}>
            <ArrowLeft size={20} aria-hidden="true" /> Quay lại
          </Button>
        )}
        {content}
      </div>
    ) : (
      content
    );
  }

  const totalRows = activeLayout?.totalRows ?? 0;
  const totalCols = activeLayout?.totalCols ?? 0;
  const seats = activeLayout?.seats ?? [];
  const cellWidth = designer
    ? Math.max(2, (64 * zoom) / 100)
    : Math.max(16, Math.round((64 * zoom) / 100));
  const gridGap = designer ? Math.max(0.5, (6 * zoom) / 100) : 6;
  const activeSelection = drag.dragArea ?? selection;
  const pairPreview =
    tool === 'COUPLE_PAIR' && (drag.dragArea || drag.hover)
      ? previewCoupleArea(activeLayout, drag.dragArea ?? drag.hover)
      : null;
  const seatsByPosition = new Map(
    seats.map((seat) => [`${seat.positionY}:${seat.positionX}`, seat]),
  );

  function clearInteraction() {
    setSelection(null);
    setCoupleAnchor(null);
    setErrorMessage('');
    setFeedback('');
  }
  function selectArea(area) {
    clearInteraction();
    setTool('SELECT');
    setSelection(expandSingleCouple(activeLayout, area));
  }
  function editCell(row, col) {
    clearInteraction();
    const seat = seatsByPosition.get(row + ':' + col);
    if (seat) setEditingSeat(seat);
    else selectArea(cellArea(row, col));
  }
  function applyArea(area, brush = tool) {
    if (isSavingCurrentRoom) return;
    if (brush === 'SELECT') {
      if (area.top === area.bottom && area.left === area.right) editCell(area.top, area.left);
      else selectArea(area);
      return;
    }
    setErrorMessage('');
    setFeedback('');
    try {
      const next = paintSeatArea(activeLayout, area, brush);
      setDraft(next);
      setSelection(null);
    } catch (error) {
      setErrorMessage(error.message);
    }
  }
  function chooseTool(next) {
    drag.clearPending();
    if (designer && selection && next !== 'SELECT') {
      applyArea(selection, next);
      return;
    }
    clearInteraction();
    setTool(next);
  }
  function jumpHistory(delta) {
    if (isSavingCurrentRoom || !currentDraft?.history?.[currentDraft.index + delta]) return;
    drag.clearPending();
    clearInteraction();
    const index = currentDraft.index + delta;
    const layout = currentDraft.history[index];
    setDraftState({ ...currentDraft, index, layout, version: currentDraft.version + 1 });
    setDimensionsState({ roomId, rows: layout.totalRows, cols: layout.totalCols });
  }
  function saveLayout() {
    if (isSavingCurrentRoom || !activeLayout) return;
    if (designer && drag.flushPending()) {
      requestAnimationFrame(() => saveActionRef.current?.());
      return;
    }
    if (designer && !dirty) return;
    if (designer && dimensionsChanged) {
      setErrorMessage('Bấm Áp dụng kích thước trước khi lưu sơ đồ.');
      return;
    }
    setSelection(null);
    saveMutation.mutate({
      targetRoomId: roomId,
      expectedVersion: currentDraft?.version ?? 0,
      payload: { totalRows, totalCols, seats },
    });
  }
  function shortcuts(event) {
    if (
      !designer ||
      (event.target.closest?.('dialog') &&
        event.target.closest('dialog') !== designerRef.current?.closest('dialog'))
    )
      return;
    if (event.key === 'Escape' && (selection || more)) {
      event.preventDefault();
      event.stopPropagation();
      if (more) setMore(false);
      else clearInteraction();
      return;
    }
    if (!event.ctrlKey && !event.metaKey) return;
    const key = event.key.toLowerCase();
    if (key === 's') {
      event.preventDefault();
      if (dirty || drag.hasPending()) saveLayout();
    } else if (['z', 'y'].includes(key) && !['INPUT', 'TEXTAREA'].includes(event.target.tagName)) {
      event.preventDefault();
      if (drag.hasPending()) {
        if (key === 'z' && !event.shiftKey) drag.clearPending();
        else drag.flushPending();
        return;
      }
      jumpHistory(key === 'y' || event.shiftKey ? 1 : -1);
    }
  }
  function fitCanvas() {
    const canvas = canvasRef.current;
    if (!canvas || !totalCols || !totalRows) return;
    const ratio = Math.min(
      (canvas.clientWidth - 28) / (totalCols * 70 + 44),
      (canvas.clientHeight - 100) / (totalRows * 64 + 32),
    );
    setZoom(Math.max(3, Math.min(115, Math.floor(ratio * 100))));
    setFit(true);
  }
  function applyMore(action) {
    setMore(false);
    setSelection(null);
    setErrorMessage('');
    setFeedback('');
    try {
      if (action === 'fill') applyArea(allCells(activeLayout), 'FILL');
      if (action === 'normal') applyArea(allCells(activeLayout), 'NORMAL');
      if (action === 'relabel') setDraft(relabelSeatLayout(activeLayout));
      if (action === 'restore') {
        setDraft(serverLayout);
        setDimensionsState({ roomId, rows: serverLayout.totalRows, cols: serverLayout.totalCols });
      }
      if (action === 'edit') onEditRoomInfo?.();
    } catch (error) {
      setErrorMessage(error.message);
    }
  }
  function moveCellFocus(event, row, col) {
    const offsets = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] };
    let next = offsets[event.key]?.map((offset, index) => (index === 0 ? row : col) + offset);
    if (event.key === 'Home') next = [event.ctrlKey ? 0 : row, 0];
    if (event.key === 'End') next = [event.ctrlKey ? totalRows - 1 : row, totalCols - 1];
    if (!next) return;
    event.preventDefault();
    canvasRef.current
      ?.querySelector('[data-layout-row="' + next[0] + '"][data-layout-col="' + next[1] + '"]')
      ?.focus();
  }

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
    setSelection(null);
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
    setSelection(null);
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
    <section
      ref={designerRef}
      onKeyDown={shortcuts}
      className={
        designer
          ? 'flex min-h-0 flex-1 flex-col bg-background'
          : 'min-w-0 space-y-4 rounded-control border border-border bg-surface p-3 sm:p-5'
      }
    >
      <header
        className={
          'flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between ' +
          (designer ? 'border-b border-border bg-surface px-4 py-3 sm:px-6' : '')
        }
      >
        <div className="flex min-w-0 flex-1 items-center gap-3">
          {designer && onClose && (
            <Button
              type="button"
              variant="ghost"
              aria-label="Đóng"
              title="Quay lại sơ đồ"
              disabled={isSavingCurrentRoom}
              onClick={onClose}
            >
              <ArrowLeft size={22} aria-hidden="true" />
            </Button>
          )}
          <div className="min-w-0">
            <h2 className="text-heading-sm font-bold text-foreground">
              {designer && roomName ? roomName : 'Trình chỉnh sửa sơ đồ ghế'}
              {designer && roomStatus && (
                <span className="ml-3 text-small font-medium text-muted-foreground">
                  {roomStatus === 'ACTIVE' ? '● Hoạt động' : '● Ngừng hoạt động'}
                </span>
              )}
            </h2>
            <p className="text-small tabular-nums text-muted-foreground">
              {designer
                ? 'Trình chỉnh sửa sơ đồ ghế' + (screenType ? ' · ' + screenType : '') + ' · '
                : ''}
              Phiên bản v{serverLayout?.layoutVersion ?? 1} · {totalRows} hàng × {totalCols} cột (
              {seats.length} ghế)
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {(!designer || seats.length === 0) && (
            <Button
              type="button"
              variant="outline"
              disabled={isSavingCurrentRoom || seats.length > 0}
              onClick={() => handleGenerateGrid(4, 6)}
            >
              Tạo lưới mẫu 4×6
            </Button>
          )}
          {seats.length === 0 && totalRows > 0 && totalCols > 0 && (
            <Button
              type="button"
              variant="secondary"
              disabled={isSavingCurrentRoom}
              onClick={() => handleGenerateGrid(totalRows, totalCols)}
            >
              Tạo ghế theo kích thước
            </Button>
          )}
          {designer && (
            <>
              <span
                className={
                  'self-center text-small ' + (dirty ? 'text-primary' : 'text-muted-foreground')
                }
              >
                {dirty ? 'Chưa lưu thay đổi' : 'Đã lưu'}
              </span>
              <Button
                type="button"
                variant="ghost"
                aria-label="Hoàn tác"
                title="Hoàn tác (Ctrl+Z)"
                disabled={isSavingCurrentRoom || !currentDraft?.history?.[currentDraft.index - 1]}
                onClick={() => jumpHistory(-1)}
              >
                <Undo2 size={20} aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                aria-label="Làm lại"
                title="Làm lại (Ctrl+Y)"
                disabled={isSavingCurrentRoom || !currentDraft?.history?.[currentDraft.index + 1]}
                onClick={() => jumpHistory(1)}
              >
                <Redo2 size={20} aria-hidden="true" />
              </Button>
            </>
          )}
          <Button
            type="button"
            loading={isSavingCurrentRoom}
            disabled={!activeLayout || (designer && !dirty)}
            onClick={saveLayout}
          >
            {isSavingCurrentRoom ? 'Đang lưu…' : 'Lưu sơ đồ ghế'}
          </Button>
        </div>
      </header>

      <div
        className={
          designer
            ? 'grid min-h-0 min-w-0 flex-1 gap-0 lg:grid-cols-[minmax(0,1fr)_20rem] lg:grid-rows-1'
            : 'grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_18rem]'
        }
      >
        <div
          className={
            designer
              ? 'flex min-h-0 min-w-0 flex-col gap-3 p-3 sm:p-5'
              : 'min-w-0 space-y-3 p-3 sm:p-5'
          }
        >
          {(tool === 'ADD' || tool === 'REMOVE') && (
            <p className="text-small text-muted-foreground" aria-live="polite">
              {tool === 'ADD'
                ? 'Chọn một ô trống để thêm ghế mới.'
                : 'Chọn ghế để xóa. Ghế đôi sẽ được xóa theo cặp.'}
            </p>
          )}

          {coupleAnchor && (
            <p className="text-xs font-medium text-primary">
              Đã chọn ghế đầu tiên <strong>{coupleAnchor.seatCode}</strong> — hãy chọn ghế liền kề
              cùng hàng để ghép cặp đôi.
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

          {totalRows > 0 && totalCols > 0 && (
            <p className="text-xs text-muted-foreground lg:hidden">
              Cuộn trong sơ đồ để xem các hàng và cột còn lại.
            </p>
          )}
          {totalRows === 0 || totalCols === 0 ? (
            <EmptyState
              title="Phòng chưa có ghế"
              description="Bấm 'Tạo lưới mẫu 4×6' để khởi tạo nhanh sơ đồ ghế."
            />
          ) : (
            <div
              ref={canvasRef}
              role="region"
              aria-label="Lưới sơ đồ ghế"
              tabIndex={0}
              className={
                designer
                  ? 'h-[clamp(20rem,50dvh,34rem)] min-h-0 max-w-full flex-1 overflow-auto rounded-control border border-border bg-surface p-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus lg:h-auto'
                  : 'min-h-[320px] max-w-full overflow-auto rounded-control border border-border bg-surface p-5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus'
              }
            >
              <div
                className="sticky left-0 mx-auto mb-4 w-full max-w-md pt-2 text-center text-small font-semibold text-muted-foreground"
                aria-hidden="true"
              >
                <svg
                  viewBox="0 0 600 38"
                  preserveAspectRatio="none"
                  className="mx-auto h-8 w-[90%]"
                >
                  <path
                    d="M10 32 Q300 4 590 32"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="3"
                    strokeLinecap="round"
                    vectorEffect="non-scaling-stroke"
                  />
                </svg>
                Màn hình
              </div>
              <div
                className="mx-auto grid w-max select-none gap-1.5"
                {...drag.events}
                style={{
                  touchAction: designer && fit ? 'none' : undefined,
                  gap: gridGap,
                  gridTemplateColumns:
                    (designer ? Math.max(4, (44 * zoom) / 100) + 'px' : '2rem') +
                    ' repeat(' +
                    Math.max(totalCols, 1) +
                    ', ' +
                    cellWidth +
                    'px)',
                }}
              >
                {Array.from({ length: totalCols }, (_, col) => (
                  <button
                    key={'col-' + col}
                    type="button"
                    disabled={!designer || isSavingCurrentRoom}
                    aria-label={'Chọn cột ' + (col + 1)}
                    className={
                      'rounded-control py-1 text-center text-small font-semibold tabular-nums ' +
                      (selection && selection.left <= col && selection.right >= col
                        ? 'bg-secondary-background text-primary'
                        : 'text-muted-foreground hover:bg-surface-hover')
                    }
                    style={{ gridColumn: col + 2, gridRow: 1 }}
                    onClick={() =>
                      selectArea({ top: 0, bottom: totalRows - 1, left: col, right: col })
                    }
                  >
                    {col + 1}
                  </button>
                ))}
                {Array.from({ length: totalRows }, (_, row) => (
                  <button
                    key={'row-' + row}
                    type="button"
                    disabled={!designer || isSavingCurrentRoom}
                    aria-label={'Chọn hàng ' + rowIndexToLabel(row)}
                    className={
                      'sticky left-0 z-10 rounded-control text-center text-small font-semibold ' +
                      (selection && selection.top <= row && selection.bottom >= row
                        ? 'bg-secondary-background text-primary'
                        : 'bg-surface text-muted-foreground hover:bg-surface-hover')
                    }
                    style={{ gridColumn: 1, gridRow: row + 2 }}
                    onClick={() =>
                      selectArea({ top: row, bottom: row, left: 0, right: totalCols - 1 })
                    }
                  >
                    {seats.find((seat) => seat.positionY === row)?.rowLabel ?? rowIndexToLabel(row)}
                  </button>
                ))}
                {Array.from({ length: totalRows * totalCols }, (_, index) => {
                  const positionY = Math.floor(index / totalCols);
                  const positionX = index % totalCols;
                  const seat = seatsByPosition.get(positionY + ':' + positionX);
                  const isAnchor =
                    coupleAnchor?.positionX === positionX && coupleAnchor?.positionY === positionY;
                  const pairedSide =
                    designer && seat?.seatTypeCode === 'COUPLE' && seat.seatGroupId
                      ? seatsByPosition.get(positionY + ':' + (positionX + 1))?.seatGroupId ===
                        seat.seatGroupId
                        ? 'left'
                        : seatsByPosition.get(positionY + ':' + (positionX - 1))?.seatGroupId ===
                            seat.seatGroupId
                          ? 'right'
                          : ''
                      : '';
                  const pairPartner =
                    pairedSide === 'left'
                      ? seatsByPosition.get(positionY + ':' + (positionX + 1))
                      : pairedSide === 'right'
                        ? seatsByPosition.get(positionY + ':' + (positionX - 1))
                        : null;
                  const iconSize = Math.max(2, Math.round((24 * zoom) / 100));
                  const pairJoin =
                    pairedSide === 'left'
                      ? ' z-10 overflow-visible rounded-r-none! border-r-0!'
                      : pairedSide === 'right'
                        ? ' rounded-l-none! border-l-0!'
                        : '';
                  const selected = inArea(activeSelection, positionY, positionX);
                  const pairHint = pairPreview && inArea(pairPreview.area, positionY, positionX);
                  const activeStyle =
                    pairHint && pairPreview.error
                      ? 'ring-2 ring-inset ring-destructive bg-surface-active'
                      : selected || pairHint
                        ? 'ring-2 ring-inset ring-primary bg-secondary-background'
                        : '';
                  const cellHeight = designer
                    ? Math.max(2, (56 * zoom) / 100)
                    : Math.max(16, Math.round((56 * zoom) / 100));
                  return (
                    <button
                      key={positionY + ':' + positionX}
                      type="button"
                      data-layout-row={positionY}
                      data-layout-col={positionX}
                      tabIndex={
                        designer &&
                        !(
                          positionY === Math.min(focusCell.row, totalRows - 1) &&
                          positionX === Math.min(focusCell.col, totalCols - 1)
                        )
                          ? -1
                          : 0
                      }
                      onFocus={() => {
                        if (designer) setFocusCell({ row: positionY, col: positionX });
                      }}
                      disabled={isSavingCurrentRoom || (!designer && !seat && tool !== 'ADD')}
                      aria-pressed={Boolean(isAnchor || selected)}
                      aria-label={
                        seat
                          ? 'Ghế ' +
                            seat.seatCode +
                            ' - ' +
                            seat.seatTypeCode +
                            ' - ' +
                            seat.status +
                            (isAnchor ? ' - Đang chọn' : '')
                          : 'Ô trống hàng ' +
                            (positionY + 1) +
                            ', cột ' +
                            (positionX + 1) +
                            (tool === 'ADD' ? ' — Thêm ghế' : '')
                      }
                      className={
                        'relative flex min-w-0 flex-col items-center justify-center gap-0.5 rounded-control py-1 text-center text-metadata font-semibold transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus ' +
                        (pairedSide ? 'px-0 ' : 'px-1 ') +
                        (pairedSide === 'left' ? '' : 'overflow-hidden ') +
                        (seat
                          ? seatStyle(seat, isAnchor)
                          : 'border border-dashed border-border-interactive bg-background text-muted-foreground') +
                        ' ' +
                        activeStyle +
                        pairJoin
                      }
                      style={{
                        gridColumn: positionX + 2,
                        gridRow: positionY + 2,
                        minHeight: cellHeight,
                        ...(designer && zoom < 45
                          ? { padding: 0, fontSize: (10 * zoom) / 100 + 'px' }
                          : {}),
                        ...(pairedSide === 'left'
                          ? { marginRight: -gridGap / 2 }
                          : pairedSide === 'right'
                            ? { marginLeft: -gridGap / 2 }
                            : {}),
                      }}
                      onClick={(event) =>
                        designer
                          ? drag.click(event, positionY, positionX)
                          : handleGridCellClick(positionX, positionY, seat)
                      }
                      onKeyDown={(event) => {
                        if (designer) moveCellFocus(event, positionY, positionX);
                      }}
                    >
                      {seat ? (
                        <>
                          {designer ? (
                            pairedSide === 'left' ? (
                              <span
                                aria-hidden="true"
                                className="relative flex w-full shrink-0 items-center justify-center"
                                style={{ height: iconSize }}
                              >
                                <span className="pointer-events-none absolute top-1/2 left-full z-10 -translate-x-1/2 -translate-y-1/2">
                                  <SeatGlyph
                                    type="COUPLE"
                                    off={
                                      seat.status === 'INACTIVE' &&
                                      pairPartner?.status === 'INACTIVE'
                                    }
                                    size={Math.max(2, Math.round((30 * zoom) / 100))}
                                  />
                                </span>
                              </span>
                            ) : pairedSide === 'right' ? (
                              <span
                                aria-hidden="true"
                                className="shrink-0"
                                style={{ height: iconSize }}
                              />
                            ) : (
                              <SeatGlyph
                                type={seat.seatTypeCode}
                                off={seat.status === 'INACTIVE'}
                                size={iconSize}
                              />
                            )
                          ) : seat.seatTypeCode === 'COUPLE' ? (
                            <Sofa size={20} aria-hidden="true" />
                          ) : (
                            <Armchair size={20} aria-hidden="true" />
                          )}
                          {zoom >= 45 && (
                            <span
                              className={
                                (seat.status === 'INACTIVE' ? 'line-through ' : '') +
                                (pairedSide ? 'px-1 ' : '') +
                                'max-w-full truncate'
                              }
                            >
                              {seat.seatCode}
                            </span>
                          )}
                          {!designer && (
                            <span className="text-[10px] font-normal">
                              {isAnchor
                                ? 'Đang chọn'
                                : seat.status === 'INACTIVE'
                                  ? 'KHÓA'
                                  : seat.seatTypeCode}
                            </span>
                          )}
                          {designer && seat.status === 'INACTIVE' && zoom >= 60 && (
                            <span className="text-[9px]">KHÓA</span>
                          )}
                        </>
                      ) : zoom >= 60 ? (
                        designer ? (
                          'Lối đi'
                        ) : tool === 'ADD' ? (
                          '+ Thêm'
                        ) : (
                          'Trống'
                        )
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-control border border-border bg-surface p-2">
            <span className="text-small tabular-nums text-muted-foreground">
              {totalRows} hàng × {totalCols} cột
            </span>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                aria-label="Thu nhỏ sơ đồ"
                disabled={zoom <= (designer ? 10 : 75)}
                onClick={() => {
                  setFit(false);
                  setZoom((value) => Math.max(designer ? 10 : 75, value - (designer ? 10 : 25)));
                }}
              >
                <ZoomOut size={19} aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="outline"
                aria-label="Đặt lại tỷ lệ sơ đồ"
                onClick={() => {
                  setFit(false);
                  setZoom(100);
                }}
              >
                {zoom}%
              </Button>
              <Button
                type="button"
                variant="ghost"
                aria-label="Phóng to sơ đồ"
                disabled={zoom >= (designer ? 200 : 150)}
                onClick={() => {
                  setFit(false);
                  setZoom((value) => Math.min(designer ? 200 : 150, value + (designer ? 10 : 25)));
                }}
              >
                <ZoomIn size={19} aria-hidden="true" />
              </Button>
              {designer && (
                <Button type="button" variant="ghost" aria-pressed={fit} onClick={fitCanvas}>
                  Vừa khung
                </Button>
              )}
            </div>
          </div>
          {designer && selection ? (
            <div className="flex items-center justify-between gap-2 text-small text-primary">
              <p role="status">
                Đã chọn{' '}
                {(selection.right - selection.left + 1) * (selection.bottom - selection.top + 1)} ô.
                Chọn công cụ để áp dụng.
              </p>
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  canvasRef.current
                    ?.querySelector(
                      '[data-layout-row="' +
                        selection.top +
                        '"][data-layout-col="' +
                        selection.left +
                        '"]',
                    )
                    ?.focus();
                  clearInteraction();
                }}
              >
                Bỏ chọn
              </Button>
            </div>
          ) : (
            <p className="text-center text-small text-muted-foreground">
              {designer
                ? 'Bấm đúp để sửa ghế · Ctrl+Z hoàn tác · Ctrl+Y làm lại · Ctrl+S lưu'
                : 'Chọn công cụ rồi bấm vào ghế hoặc ô trống để chỉnh sửa.'}
            </p>
          )}
        </div>
        <aside className="min-w-0 space-y-5 border-t border-border bg-surface p-4 lg:overflow-y-auto lg:border-l lg:border-t-0">
          <section className="space-y-2">
            <div className="relative flex items-center justify-between">
              <h3 className="font-bold text-foreground">Công cụ</h3>
              {designer && (
                <div ref={moreRef} className="relative">
                  <Button
                    type="button"
                    variant="outline"
                    aria-label="Thao tác khác"
                    aria-expanded={more}
                    onClick={() => setMore(!more)}
                  >
                    <Ellipsis size={19} aria-hidden="true" />
                  </Button>
                  {more && (
                    <div className="absolute right-0 top-full z-20 mt-1 w-60 rounded-control border border-border bg-surface p-1 shadow-lg">
                      {[
                        [onEditRoomInfo && 'edit', 'Sửa thông tin phòng'],
                        ['fill', 'Điền ghế vào ô trống'],
                        ['relabel', 'Đánh số lại theo hàng'],
                        ['normal', 'Đặt toàn bộ thành ghế thường'],
                        ['restore', 'Khôi phục sơ đồ đã lưu'],
                      ]
                        .filter(([action]) => action)
                        .map(([action, label]) => (
                          <button
                            key={action}
                            type="button"
                            disabled={
                              isSavingCurrentRoom ||
                              (['fill', 'normal'].includes(action) && (!totalRows || !totalCols))
                            }
                            className="min-h-11 w-full rounded-control px-3 text-left text-small hover:bg-surface-hover disabled:opacity-50"
                            onClick={() => applyMore(action)}
                          >
                            {label}
                          </button>
                        ))}
                    </div>
                  )}
                </div>
              )}
            </div>
            <div
              className="grid grid-cols-2 gap-2"
              role="toolbar"
              aria-label="Công cụ chỉnh sửa ghế"
            >
              {(designer ? DESIGNER_TOOLS : TOOLS).map((t) => (
                <Button
                  key={t.id}
                  type="button"
                  variant={tool === t.id ? 'default' : 'outline'}
                  className="flex min-h-16 flex-col gap-1 px-2 py-2"
                  aria-pressed={tool === t.id}
                  disabled={isSavingCurrentRoom}
                  onClick={() => chooseTool(t.id)}
                >
                  {t.id === 'SELECT' ? (
                    <MousePointer2 size={22} aria-hidden="true" />
                  ) : ['NORMAL', 'VIP', 'COUPLE_PAIR'].includes(t.id) && designer ? (
                    <SeatGlyph type={t.id === 'COUPLE_PAIR' ? 'COUPLE' : t.id} />
                  ) : t.id === 'COUPLE_PAIR' ? (
                    <Sofa size={22} aria-hidden="true" />
                  ) : t.id === 'ADD' ? (
                    <Plus size={22} aria-hidden="true" />
                  ) : t.id === 'REMOVE' ? (
                    designer ? (
                      <GripVertical size={22} aria-hidden="true" />
                    ) : (
                      <Trash2 size={22} aria-hidden="true" />
                    )
                  ) : t.id === 'TOGGLE_BLOCK' ? (
                    <LockKeyhole size={22} aria-hidden="true" />
                  ) : (
                    <Armchair size={22} aria-hidden="true" />
                  )}
                  {t.label}
                </Button>
              ))}
            </div>
            {designer && (
              <p className="text-small text-muted-foreground">
                {DESIGNER_TOOLS.find((item) => item.id === tool)?.hint}
              </p>
            )}
          </section>
          <section className="space-y-3 border-t border-border pt-4">
            <h3 className="font-bold text-foreground">Kích thước lưới</h3>
            <div className="grid grid-cols-2 items-end gap-3">
              <RoomDimensionField
                id="seat-layout-rows"
                label="Số hàng"
                disabled={isSavingCurrentRoom}
                min={0}
                max={50}
                value={gridDimensions.rows}
                onChange={(value) => setDimensionsState({ ...gridDimensions, rows: Number(value) })}
              />
              <RoomDimensionField
                id="seat-layout-columns"
                label="Số cột"
                disabled={isSavingCurrentRoom}
                min={0}
                max={50}
                value={gridDimensions.cols}
                onChange={(value) => setDimensionsState({ ...gridDimensions, cols: Number(value) })}
              />
              <Button
                type="button"
                variant="outline"
                className="col-span-2"
                disabled={isSavingCurrentRoom}
                onClick={handleResizeGrid}
              >
                Áp dụng kích thước
              </Button>
            </div>
          </section>
          <section className="space-y-3 border-t border-border pt-4">
            <h3 className="flex justify-between font-bold text-foreground">
              Tổng số ghế vật lý <span className="tabular-nums">{seats.length}</span>
            </h3>
            {seats.length > 0 && (
              <div
                className="grid gap-2 text-small text-muted-foreground"
                aria-label="Thống kê ghế trong sơ đồ"
              >
                {['NORMAL', 'VIP', 'COUPLE'].map((seatType) => (
                  <span key={seatType} className="inline-flex items-center gap-1.5">
                    {seatType === 'COUPLE' ? (
                      <Sofa size={16} aria-hidden="true" />
                    ) : (
                      <Armchair size={16} aria-hidden="true" />
                    )}
                    <strong className="tabular-nums text-foreground">
                      {seatType === 'COUPLE'
                        ? new Set(
                            seats
                              .filter((seat) => seat.seatTypeCode === 'COUPLE')
                              .map((seat) => seat.seatGroupId)
                              .filter(Boolean),
                          ).size
                        : seats.filter((seat) => seat.seatTypeCode === seatType).length}
                    </strong>
                    {seatType === 'NORMAL'
                      ? 'ghế thường'
                      : seatType === 'VIP'
                        ? 'ghế VIP'
                        : 'cặp ghế đôi (' +
                          seats.filter((seat) => seat.seatTypeCode === 'COUPLE').length +
                          ' ghế vật lý)'}
                  </span>
                ))}
                <span>
                  <strong className="tabular-nums text-foreground">
                    {seats.filter((seat) => seat.status === 'INACTIVE').length}
                  </strong>{' '}
                  ghế tạm ngưng
                </span>
              </div>
            )}

            <p className="text-small text-muted-foreground">
              Ô trống / lối đi: {totalRows * totalCols - seats.length}
            </p>
          </section>
        </aside>
      </div>
      {editingSeat && designer && (
        <SeatPropertiesDialog
          seat={editingSeat}
          layout={activeLayout}
          onClose={() => setEditingSeat(null)}
          onApply={(next) => {
            setDraft(next);
            setEditingSeat(null);
          }}
        />
      )}
    </section>
  );
}
