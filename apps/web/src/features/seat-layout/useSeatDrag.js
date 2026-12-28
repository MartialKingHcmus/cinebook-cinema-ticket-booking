import { useEffect, useRef, useState } from 'react';
import { cellArea } from './designer-layout.js';

function hit(element) {
  const target = element?.closest?.('[data-layout-row][data-layout-col]');
  return target && { row: Number(target.dataset.layoutRow), col: Number(target.dataset.layoutCol) };
}
function rectangle(a, b) {
  return {
    top: Math.min(a.row, b.row),
    bottom: Math.max(a.row, b.row),
    left: Math.min(a.col, b.col),
    right: Math.max(a.col, b.col),
  };
}

export function useSeatDrag({ enabled, tool, fit, onArea, onEdit }) {
  const start = useRef(null);
  const pending = useRef(null);
  const ignoreClick = useRef(false);
  const [dragArea, setDragArea] = useState(null);
  const [hover, setHover] = useState(null);

  useEffect(() => {
    if (!enabled) return;
    function flushPending(event) {
      const action = pending.current;
      if (
        event.type === 'keydown' &&
        (event.ctrlKey || event.metaKey) &&
        ['s', 'z', 'y'].includes(event.key.toLowerCase())
      )
        return;
      if (!action || (event.type === 'pointerdown' && action.target.contains(event.target))) return;
      clearTimeout(action.timer);
      pending.current = null;
      if (event.key !== 'Escape') action.run();
    }
    document.addEventListener('pointerdown', flushPending, true);
    document.addEventListener('keydown', flushPending, true);
    return () => {
      document.removeEventListener('pointerdown', flushPending, true);
      document.removeEventListener('keydown', flushPending, true);
      clearTimeout(pending.current?.timer);
      pending.current = null;
    };
  }, [enabled]);

  function positionAt(event) {
    const element = document.elementFromPoint?.(event.clientX, event.clientY) ?? event.target;
    return event.currentTarget.contains(element) ? hit(element) : null;
  }
  function cancel() {
    start.current = null;
    setDragArea(null);
  }

  return {
    dragArea,
    hover,
    hasPending() {
      return Boolean(pending.current);
    },
    flushPending() {
      const action = pending.current;
      if (!action) return false;
      clearTimeout(action.timer);
      pending.current = null;
      action.run();
      return true;
    },
    clearPending() {
      clearTimeout(pending.current?.timer);
      pending.current = null;
    },
    click(event, row, col) {
      if (!enabled) return;
      if (ignoreClick.current && event.detail) {
        ignoreClick.current = false;
        return;
      }
      const target = event.currentTarget;
      const action = () => onArea(cellArea(row, col));
      if (pending.current?.target === target) {
        clearTimeout(pending.current.timer);
        pending.current = null;
        onEdit(row, col);
      } else if (!event.detail || tool === 'SELECT') action();
      else {
        const timer = setTimeout(() => {
          pending.current = null;
          action();
        }, 260);
        pending.current = { target, timer, run: action };
      }
    },
    events: enabled
      ? {
          onPointerOver(event) {
            if (!start.current && tool === 'COUPLE_PAIR' && event.pointerType !== 'touch') {
              const cell = hit(event.target);
              setHover(cell ? cellArea(cell.row, cell.col) : null);
            }
          },
          onPointerLeave() {
            setHover(null);
          },
          onPointerDown(event) {
            if (event.button !== 0 || event.isPrimary === false) return;
            const cell = hit(event.target);
            if (!cell || (event.pointerType === 'touch' && !fit)) return;
            ignoreClick.current = false;
            setHover(null);
            start.current = cell;
            event.target
              .closest?.('[data-layout-row][data-layout-col]')
              ?.setPointerCapture?.(event.pointerId);
          },
          onPointerMove(event) {
            if (!start.current || event.isPrimary === false) return;
            const cell = positionAt(event);
            if (!cell) return;
            setDragArea(
              cell.row === start.current.row && cell.col === start.current.col
                ? null
                : rectangle(start.current, cell),
            );
          },
          onPointerUp(event) {
            if (!start.current || event.isPrimary === false) return;
            const cell = positionAt(event);
            if (!cell) ignoreClick.current = true;
            else if (cell.row !== start.current.row || cell.col !== start.current.col) {
              ignoreClick.current = true;
              clearTimeout(pending.current?.timer);
              pending.current = null;
              onArea(rectangle(start.current, cell));
            }
            cancel();
          },
          onPointerCancel: cancel,
          onLostPointerCapture: cancel,
        }
      : {},
  };
}
