// @vitest-environment jsdom
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ConfirmDialog } from './confirm-dialog.jsx';

let originalShowModal;
let originalClose;

beforeEach(() => {
  originalShowModal = HTMLDialogElement.prototype.showModal;
  originalClose = HTMLDialogElement.prototype.close;
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
});

afterEach(() => {
  cleanup();
  if (originalShowModal) HTMLDialogElement.prototype.showModal = originalShowModal;
  else delete HTMLDialogElement.prototype.showModal;
  if (originalClose) HTMLDialogElement.prototype.close = originalClose;
  else delete HTMLDialogElement.prototype.close;
  vi.restoreAllMocks();
});

function BaseDialog({ loading = false, onClose = vi.fn(), onConfirm = vi.fn() }) {
  return (
    <ConfirmDialog
      open
      loading={loading}
      onClose={onClose}
      onConfirm={onConfirm}
      title="Confirm action"
      description="This action changes the selected record."
      confirmLabel="Confirm"
      cancelLabel="Cancel"
    />
  );
}

it('ignores Escape cancellation while confirmation is loading', () => {
  const onClose = vi.fn();
  render(<BaseDialog loading onClose={onClose} />);
  const dialog = screen.getByRole('dialog', { name: 'Confirm action' });
  const event = new Event('cancel', { bubbles: true, cancelable: true });
  dialog.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  expect(dialog.open).toBe(true);
  expect(onClose).not.toHaveBeenCalled();
});

it('blocks header close and cancel while loading', () => {
  const onClose = vi.fn();
  const onConfirm = vi.fn();
  render(<BaseDialog loading onClose={onClose} onConfirm={onConfirm} />);
  const dialog = screen.getByRole('dialog', { name: 'Confirm action' });
  const buttons = [...dialog.querySelectorAll('button')];
  const headerClose = buttons[0];
  const cancel = screen.getByRole('button', { name: 'Cancel' });
  const confirm = buttons.at(-1);
  expect(cancel.disabled).toBe(true);
  expect(confirm.disabled).toBe(true);
  fireEvent.click(headerClose);
  fireEvent.click(cancel);
  fireEvent.click(confirm);
  expect(onClose).not.toHaveBeenCalled();
  expect(onConfirm).not.toHaveBeenCalled();
});

it('prevents duplicate confirmation while loading and recovers when loading ends', () => {
  const onConfirm = vi.fn();
  function Harness() {
    const [loading, setLoading] = useState(false);
    return (
      <>
        <button type="button" onClick={() => setLoading(false)}>
          Finish request
        </button>
        <ConfirmDialog
          open
          loading={loading}
          onClose={vi.fn()}
          onConfirm={() => {
            onConfirm();
            setLoading(true);
          }}
          title="Confirm action"
          description="This action changes the selected record."
          confirmLabel="Confirm"
        />
      </>
    );
  }
  render(<Harness />);
  fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
  let confirm = [...screen.getByRole('dialog').querySelectorAll('button')].at(-1);
  fireEvent.click(confirm);
  expect(onConfirm).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Finish request' }));
  confirm = [...screen.getByRole('dialog').querySelectorAll('button')].at(-1);
  expect(confirm.disabled).toBe(false);
  fireEvent.click(confirm);
  expect(onConfirm).toHaveBeenCalledTimes(2);
});

it('returns focus to the trigger after loading ends and the dialog closes', () => {
  function Harness() {
    const [open, setOpen] = useState(false);
    const [loading, setLoading] = useState(true);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Open confirmation
        </button>
        <button type="button" onClick={() => setLoading(false)}>
          Finish request
        </button>
        <ConfirmDialog
          open={open}
          loading={loading}
          onClose={() => setOpen(false)}
          onConfirm={vi.fn()}
          title="Confirm action"
          description="This action changes the selected record."
        />
      </>
    );
  }
  render(<Harness />);
  const trigger = screen.getByRole('button', { name: 'Open confirmation' });
  trigger.focus();
  fireEvent.click(trigger);
  expect(screen.getByRole('dialog', { name: 'Confirm action' }).open).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Finish request' }));
  fireEvent.click(screen.getByRole('button', { name: 'Hủy' }));
  expect(screen.queryByRole('dialog', { name: 'Confirm action' })).toBeNull();
  expect(document.activeElement).toBe(trigger);
});
