import { Ellipsis } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Button } from './button.jsx';

export function RowActions({ label, children }) {
  const [open, setOpen] = useState(false);
  const groupRef = useRef(null);
  const triggerRef = useRef(null);
  const menuRef = useRef(null);
  const actionsId = useId();

  useLayoutEffect(() => {
    if (!open) return;
    const trigger = triggerRef.current;
    const menu = menuRef.current;
    const viewport = window.visualViewport;
    const topLayer = typeof menu.showPopover === 'function';

    if (topLayer) {
      menu.setAttribute('popover', 'manual');
      menu.showPopover();
    }

    function positionMenu() {
      if (window.getComputedStyle(trigger).display === 'none') {
        setOpen(false);
        return;
      }

      const anchor = trigger.getBoundingClientRect();
      if (!anchor.width) return;
      const margin = 8;
      const gap = 4;
      const top = (viewport?.offsetTop ?? 0) + margin;
      const bottom = (viewport?.offsetTop ?? 0) + (viewport?.height ?? window.innerHeight) - margin;
      const left = (viewport?.offsetLeft ?? 0) + margin;
      const right = (viewport?.offsetLeft ?? 0) + (viewport?.width ?? window.innerWidth) - margin;
      const above = anchor.top - top - gap;
      const below = bottom - anchor.bottom - gap;
      if (anchor.bottom < top || anchor.top > bottom) {
        setOpen(false);
        return;
      }

      menu.style.maxWidth = Math.min(240, right - left) + 'px';
      menu.style.maxHeight = '';
      const menuWidth = menu.offsetWidth;
      const openAbove = menu.offsetHeight > below && above > below;
      menu.style.maxHeight = Math.max(0, openAbove ? above : below) + 'px';
      menu.style.left =
        Math.max(left, Math.min(anchor.right - menuWidth, right - menuWidth)) + 'px';
      menu.style.top =
        (openAbove ? anchor.top - gap - menu.offsetHeight : anchor.bottom + gap) + 'px';
    }

    function dismissOutside(event) {
      if (!groupRef.current?.contains(event.target)) setOpen(false);
    }

    positionMenu();
    const container = trigger.closest('.cine-admin-table-region');
    const observer =
      container && typeof ResizeObserver === 'function' ? new ResizeObserver(positionMenu) : null;
    observer?.observe(container);
    document.addEventListener('click', dismissOutside);
    window.addEventListener('scroll', positionMenu, true);
    window.addEventListener('resize', positionMenu);
    viewport?.addEventListener('resize', positionMenu);
    viewport?.addEventListener('scroll', positionMenu);
    return () => {
      observer?.disconnect();
      document.removeEventListener('click', dismissOutside);
      window.removeEventListener('scroll', positionMenu, true);
      window.removeEventListener('resize', positionMenu);
      viewport?.removeEventListener('resize', positionMenu);
      viewport?.removeEventListener('scroll', positionMenu);
      if (topLayer) {
        if (menu.matches(':popover-open')) menu.hidePopover();
        menu.removeAttribute('popover');
      }
      menu.removeAttribute('style');
    };
  }, [open]);

  function dismissAndRestoreFocus() {
    setOpen(false);
    const trigger = triggerRef.current;
    if (trigger?.getClientRects().length) trigger.focus();
  }

  return (
    <div
      ref={groupRef}
      className="cine-row-actions"
      data-open={open}
      onClick={(event) => {
        const action = event.target.closest('button, a');
        if (open && action && action !== triggerRef.current) dismissAndRestoreFocus();
      }}
      onKeyDown={(event) => {
        if (!open || event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        dismissAndRestoreFocus();
      }}
    >
      <Button
        ref={triggerRef}
        type="button"
        variant="ghost"
        className="cine-row-actions-trigger px-0"
        aria-label={'Thao tác: ' + label}
        aria-expanded={open}
        aria-controls={actionsId}
        onClick={() => setOpen((previous) => !previous)}
      >
        <Ellipsis size={19} aria-hidden="true" />
      </Button>
      <div id={actionsId} ref={menuRef} className="cine-row-actions-secondary">
        {children}
      </div>
    </div>
  );
}
