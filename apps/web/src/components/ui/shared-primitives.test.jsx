// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { Checkbox, Select } from './fields.jsx';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './table.jsx';
import { Pagination } from './pagination.jsx';
import { ConfirmDialog } from './confirm-dialog.jsx';
import { Dialog } from './overlay.jsx';
import { Skeleton } from './skeleton.jsx';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('keeps Select and Checkbox controlled, labeled, and associated with helper/error text', () => {
  const selected = vi.fn();
  const changed = vi.fn();
  render(
    <>
      <Select label="Trạng thái" value="active" error="Chọn trạng thái hợp lệ." onChange={selected}>
        <option value="active">Đang hoạt động</option>
        <option value="locked">Đã khóa</option>
      </Select>
      <Checkbox
        label="Cho phép sử dụng"
        description="Có thể đổi lại sau."
        checked
        onChange={changed}
      />
    </>,
  );
  const select = screen.getByLabelText('Trạng thái');
  expect(select.value).toBe('active');
  expect(select.getAttribute('aria-invalid')).toBe('true');
  expect(document.getElementById(select.getAttribute('aria-describedby')).textContent).toBe(
    'Lỗi: Chọn trạng thái hợp lệ.',
  );
  const trigger = screen.getByRole('combobox', { name: 'Trạng thái: Đang hoạt động' });
  expect(trigger.getAttribute('aria-haspopup')).toBe('listbox');
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  expect(trigger.getAttribute('aria-controls')).toBeNull();
  expect(trigger.getAttribute('aria-invalid')).toBe('true');
  expect(trigger.getAttribute('aria-describedby')).toBe(select.getAttribute('aria-describedby'));
  expect(screen.getAllByRole('combobox')).toEqual([trigger]);
  fireEvent.change(select, { target: { value: 'locked' } });
  expect(selected).toHaveBeenCalledOnce();
  const checkbox = screen.getByRole('checkbox', { name: 'Cho phép sử dụng' });
  expect(checkbox.checked).toBe(true);
  fireEvent.click(checkbox);
  expect(changed).toHaveBeenCalledOnce();
  expect(document.getElementById(checkbox.getAttribute('aria-describedby')).textContent).toBe(
    'Có thể đổi lại sau.',
  );
});

it('moves Select focus and handles Escape inside a Dialog without closing the Dialog', () => {
  const originalShowModal = HTMLDialogElement.prototype.showModal;
  const originalClose = HTMLDialogElement.prototype.close;
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
  const onClose = vi.fn();
  const onChange = vi.fn();
  try {
    render(
      <Dialog open title="Chỉnh lịch chiếu" onClose={onClose}>
        <form aria-label="Thông tin lịch chiếu">
          <Select
            label="Phòng chiếu"
            name="room"
            description="Chọn theo định dạng"
            defaultValue="room1"
            onChange={onChange}
          >
            <option value="room1">Phòng 1</option>
            <option value="room2" disabled>
              Phòng 2
            </option>
            <option value="room3">Phòng 3</option>
          </Select>
          <button type="submit">Lưu</button>
        </form>
      </Dialog>,
    );
    const dialog = screen.getByRole('dialog', { name: 'Chỉnh lịch chiếu' });
    const modal = within(dialog);
    const trigger = modal.getByRole('combobox', { name: 'Phòng chiếu: Phòng 1' });
    expect(trigger.getAttribute('aria-haspopup')).toBe('listbox');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.getElementById(trigger.getAttribute('aria-describedby')).textContent).toBe(
      'Chọn theo định dạng',
    );

    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const listbox = modal.getByRole('listbox', { name: 'Phòng chiếu' });
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(trigger.getAttribute('aria-controls')).toBe(listbox.id);
    const room1 = within(listbox).getByRole('option', { name: 'Phòng 1' });
    const room3 = within(listbox).getByRole('option', { name: 'Phòng 3' });
    expect(document.activeElement).toBe(room1);
    fireEvent.keyDown(room1, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(room3);
    fireEvent.keyDown(room3, { key: 'Home' });
    expect(document.activeElement).toBe(room1);
    fireEvent.keyDown(room1, { key: 'End' });
    expect(document.activeElement).toBe(room3);
    expect(fireEvent.keyDown(room3, { key: 'Escape' })).toBe(false);
    expect(modal.queryByRole('listbox')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(onChange).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(trigger, { key: 'ArrowUp' });
    fireEvent.keyDown(document.activeElement, { key: 'ArrowDown' });
    fireEvent.keyDown(document.activeElement, { key: ' ' });
    expect(modal.queryByRole('listbox')).toBeNull();
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.getAttribute('aria-controls')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(modal.getByRole('combobox', { name: 'Phòng chiếu: Phòng 3' })).toBe(trigger);
    expect(onChange).toHaveBeenCalledOnce();
    expect(new FormData(modal.getByRole('form')).get('room')).toBe('room3');

    fireEvent.click(trigger);
    expect(document.activeElement.textContent).toBe('Phòng 3');
    fireEvent.keyDown(document.activeElement, { key: 'Tab', shiftKey: true });
    expect(modal.queryByRole('listbox')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    fireEvent.click(trigger);
    act(() => modal.getByRole('button', { name: 'Lưu' }).focus());
    expect(modal.queryByRole('listbox')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  } finally {
    cleanup();
    if (originalShowModal) HTMLDialogElement.prototype.showModal = originalShowModal;
    else delete HTMLDialogElement.prototype.showModal;
    if (originalClose) HTMLDialogElement.prototype.close = originalClose;
    else delete HTMLDialogElement.prototype.close;
  }
});

it('preserves aria-labelledby and submits selected value from a form inside Dialog', () => {
  const originalShowModal = HTMLDialogElement.prototype.showModal;
  const originalClose = HTMLDialogElement.prototype.close;
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
  let submittedValue = null;
  try {
    render(
      <Dialog open title="Cập nhật định dạng" onClose={vi.fn()}>
        <form
          aria-label="Biểu mẫu định dạng"
          onSubmit={(event) => {
            event.preventDefault();
            submittedValue = new FormData(event.currentTarget).get('format');
          }}
        >
          <Select label={<span>Định dạng</span>} name="format" defaultValue="2D">
            <option value="2D">2D</option>
            <option value="IMAX">IMAX</option>
          </Select>
          <button type="submit">Xác nhận</button>
        </form>
      </Dialog>,
    );
    const dialog = screen.getByRole('dialog', { name: 'Cập nhật định dạng' });
    const modal = within(dialog);
    const trigger = modal.getByRole('combobox', { name: /Định dạng/ });
    expect(trigger.getAttribute('aria-labelledby')).toBeTruthy();
    expect(trigger.getAttribute('aria-label')).toBeNull();
    expect(trigger.getAttribute('aria-haspopup')).toBe('listbox');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const listbox = modal.getByRole('listbox');
    expect(trigger.getAttribute('aria-controls')).toBe(listbox.id);
    fireEvent.click(within(listbox).getByRole('option', { name: 'IMAX' }));
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(modal.getByRole('button', { name: 'Xác nhận' }));
    expect(submittedValue).toBe('IMAX');
  } finally {
    cleanup();
    if (originalShowModal) HTMLDialogElement.prototype.showModal = originalShowModal;
    else delete HTMLDialogElement.prototype.showModal;
    if (originalClose) HTMLDialogElement.prototype.close = originalClose;
    else delete HTMLDialogElement.prototype.close;
  }
});

it('keeps a controlled native checkbox unchecked/checked and synchronizes its mixed state', () => {
  const changed = vi.fn();
  const { rerender } = render(<Checkbox label="Tri-state" checked={false} onChange={changed} />);
  const checkbox = screen.getByRole('checkbox', { name: 'Tri-state' });
  expect(checkbox.type).toBe('checkbox');
  expect(checkbox.checked).toBe(false);
  expect(checkbox.indeterminate).toBe(false);
  expect(checkbox.getAttribute('aria-checked')).toBe(null);

  rerender(<Checkbox label="Tri-state" checked onChange={changed} />);
  expect(checkbox.checked).toBe(true);
  expect(checkbox.indeterminate).toBe(false);

  rerender(<Checkbox label="Tri-state" checked={false} indeterminate onChange={changed} />);
  expect(checkbox.checked).toBe(false);
  expect(checkbox.indeterminate).toBe(true);
  expect(checkbox.getAttribute('aria-checked')).toBe('mixed');

  rerender(<Checkbox label="Tri-state" checked onChange={changed} indeterminate={false} />);
  expect(checkbox.checked).toBe(true);
  expect(checkbox.indeterminate).toBe(false);
  expect(checkbox.getAttribute('aria-checked')).toBe(null);
});

it('does not cancel Space so the native checkbox can use browser activation', () => {
  render(<Checkbox label="Space checkbox" checked={false} onChange={vi.fn()} />);
  const checkbox = screen.getByRole('checkbox', { name: 'Space checkbox' });
  checkbox.focus();
  const event = new KeyboardEvent('keydown', {
    key: ' ',
    code: 'Space',
    bubbles: true,
    cancelable: true,
  });
  checkbox.dispatchEvent(event);
  expect(document.activeElement).toBe(checkbox);
  expect(event.defaultPrevented).toBe(false);
});

it('renders a semantic named table and keyboard-focusable horizontal viewport', () => {
  render(
    <Table label="Danh sách người dùng" className="min-w-[40rem]">
      <TableHeader>
        <TableRow>
          <TableHead>Email</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow>
          <TableCell>khoa@example.test</TableCell>
        </TableRow>
      </TableBody>
    </Table>,
  );
  expect(screen.getByRole('region', { name: 'Danh sách người dùng' }).tabIndex).toBe(0);
  expect(screen.getByRole('table')).toBeTruthy();
  expect(screen.getByRole('columnheader', { name: 'Email' }).getAttribute('scope')).toBe('col');
});

it('keeps pagination controlled and disables boundary actions', () => {
  const change = vi.fn();
  render(<Pagination page={2} totalPages={4} onPageChange={change} />);
  expect(screen.getByText('Trang 2 / 4')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Trang sau' }));
  expect(change).toHaveBeenCalledWith(3);
  cleanup();
  render(<Pagination page={4} totalPages={4} onPageChange={change} />);
  expect(screen.getByRole('button', { name: 'Trang sau' }).disabled).toBe(true);
});

it('presents confirmation as a controlled native dialog with an accessible title', () => {
  const originalShowModal = HTMLDialogElement.prototype.showModal;
  const originalClose = HTMLDialogElement.prototype.close;
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
  try {
    const confirm = vi.fn();
    const close = vi.fn();
    render(
      <ConfirmDialog
        open
        onClose={close}
        onConfirm={confirm}
        title="Khóa tài khoản?"
        description="Người dùng sẽ mất phiên hiện tại."
        confirmLabel="Khóa tài khoản"
      />,
    );
    expect(screen.getByRole('dialog', { name: 'Khóa tài khoản?' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Khóa tài khoản' }));
    expect(confirm).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Hủy' }));
    expect(close).toHaveBeenCalledOnce();
    cleanup();
  } finally {
    HTMLDialogElement.prototype.showModal = originalShowModal;
    HTMLDialogElement.prototype.close = originalClose;
  }
});

it('keeps Skeleton decorative and respects reduced-motion utility', () => {
  render(<Skeleton data-testid="row-skeleton" className="h-5 w-full" />);
  const skeleton = screen.getByTestId('row-skeleton');
  expect(skeleton.getAttribute('aria-hidden')).toBe('true');
  expect(skeleton.className).toContain('motion-reduce:animate-none');
  expect(skeleton.className).toContain('h-5');
});
