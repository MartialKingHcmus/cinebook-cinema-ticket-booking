import { useId, useLayoutEffect, useRef } from 'react';
import { Button } from './button.jsx';
import { cn } from '../../lib/utils.js';

function focusFallback(ref) {
  ref?.current?.focus();
}

// Pass a ref to a focusable fallback that stays mounted when the trigger may disappear.
function Modal({
  open,
  onClose,
  title,
  children,
  drawer,
  returnFocusRef,
  wide = false,
  fullScreen = false,
  hideHeader = false,
  footer,
  busy = false,
}) {
  const ref = useRef(null);
  const titleId = useId();
  useLayoutEffect(() => {
    if (!open) return;
    const dialog = ref.current;
    const trigger = document.activeElement;
    dialog.showModal();
    return () => {
      dialog.close();
      if (trigger?.isConnected && !trigger.matches(':disabled, [aria-disabled="true"]')) {
        trigger.focus();
      }
      if (document.activeElement !== trigger) {
        focusFallback(returnFocusRef);
      }
    };
  }, [open, returnFocusRef]);

  function containFocus(event) {
    if (event.key !== 'Tab' || event.target.closest?.('dialog') !== ref.current) return;
    const items = [
      ...ref.current.querySelectorAll('a[href],button,input,select,textarea,[tabindex]'),
    ].filter((el) => el.tabIndex >= 0 && !el.matches(':disabled') && el.getClientRects().length);
    const first = items[0],
      last = items.at(-1);
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }
  return (
    <dialog
      onKeyDown={containFocus}
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
      className={cn(
        'fixed max-h-[90dvh] w-[calc(100%-2rem)] max-w-lg rounded-dialog bg-surface text-foreground shadow-[var(--elevation-overlay)] backdrop:bg-black/60 open:flex open:flex-col',
        drawer ? 'inset-y-0 left-auto right-0 m-0 h-dvh max-h-dvh' : 'm-auto',
        wide && 'max-w-4xl',
        fullScreen && 'inset-0 m-0 h-dvh max-h-none w-full max-w-none rounded-none',
      )}
    >
      {hideHeader ? (
        <h2 id={titleId} className="sr-only">
          {title}
        </h2>
      ) : (
        <header
          className={cn(
            'flex shrink-0 flex-wrap items-center justify-between gap-2 p-4',
            fullScreen && 'border-b border-border px-4 sm:px-6',
          )}
        >
          <h2 id={titleId} className="min-w-0 wrap-anywhere text-heading-sm font-bold">
            {title}
          </h2>
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            Đóng
          </Button>
        </header>
      )}
      <div
        className={cn(
          'overflow-y-auto overscroll-contain p-4 wrap-anywhere',
          fullScreen && 'min-h-0 flex-1 p-0',
        )}
      >
        {children}
      </div>
      {footer && (
        <footer className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-border p-4">
          {footer}
        </footer>
      )}
    </dialog>
  );
}
export function Dialog(props) {
  return <Modal {...props} drawer={false} />;
}
export function Drawer(props) {
  return <Modal {...props} drawer />;
}
