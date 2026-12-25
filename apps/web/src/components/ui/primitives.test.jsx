// @vitest-environment jsdom
import { afterEach, it, expect, vi } from 'vitest';
import { cleanup, render, screen, fireEvent } from '@testing-library/react';
import { Input, Textarea } from './fields.jsx';
import { Toast, Card, Badge } from './feedback.jsx';
import { SeatIndicator } from './seat-indicator.jsx';
import { Button } from './button.jsx';
afterEach(cleanup);
it('associates visible labels, hints and errors while forwarding native controls', () => {
  const change = vi.fn();
  render(
    <>
      <Input label="Tên rạp" description="Tên đầy đủ" error="Bắt buộc" onChange={change} />
      <Textarea label="Ghi chú" readOnly />
      <Input label="Mã" disabled />
    </>,
  );
  const field = screen.getByLabelText('Tên rạp');
  expect(field.getAttribute('aria-invalid')).toBe('true');
  expect(
    field
      .getAttribute('aria-describedby')
      .split(' ')
      .map((id) => document.getElementById(id).textContent),
  ).toEqual(['Tên đầy đủ', 'Lỗi: Bắt buộc']);
  fireEvent.change(field, { target: { value: 'A' } });
  expect(change).toHaveBeenCalledOnce();
  expect(screen.getByLabelText('Ghi chú').readOnly).toBe(true);
  expect(screen.getByLabelText('Mã').disabled).toBe(true);
});
it('preserves a single status node when feedback changes', () => {
  const { rerender } = render(<Toast />);
  const status = screen.getByRole('status');
  rerender(<Toast message="Đã lưu" />);
  expect(screen.getByRole('status')).toBe(status);
  expect(status.textContent).toBe('Đã lưu');
});
it('retains the button name while busy and prevents duplicate submission', () => {
  const click = vi.fn();
  render(
    <Card>
      <Button loading onClick={click}>
        Lưu
      </Button>
      <Badge>ACTIVE</Badge>
    </Card>,
  );
  const button = screen.getByRole('button', { name: 'Lưu' });
  expect(button.getAttribute('aria-busy')).toBe('true');
  fireEvent.click(button);
  expect(click).not.toHaveBeenCalled();
});
it.each(['AVAILABLE', 'SELECTED', 'CURRENT_HOLD', 'HELD', 'BOOKED', 'BLOCKED'])(
  'exposes seat code and status for %s',
  (state) => {
    render(<SeatIndicator code="A01" state={state} />);
    expect(screen.getByText('A01').parentElement.textContent.length).toBeGreaterThan(3);
    expect(document.querySelector('svg').getAttribute('aria-hidden')).toBe('true');
  },
);
