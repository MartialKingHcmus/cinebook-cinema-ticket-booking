import { Armchair, Check, Diamond, Lock, X } from 'lucide-react';
import { cn } from '../../lib/utils.js';

const indicators = {
  AVAILABLE: [Armchair, 'Còn trống', 'text-seat-available'],
  SELECTED: [Check, 'Đã chọn', 'bg-seat-selected text-seat-selected-foreground'],
  CURRENT_HOLD: [Diamond, 'Bạn đang giữ', 'text-seat-current-hold'],
  HELD: [Lock, 'Người khác đang giữ', 'text-seat-held'],
  BOOKED: [Armchair, 'Đã đặt', 'border-dashed text-seat-booked'],
  BLOCKED: [X, 'Không khả dụng', 'text-seat-blocked'],
};

export function SeatIndicator({ state, code }) {
  const [Icon, label, style] = indicators[state];
  return (
    <span
      className={cn(
        'inline-flex min-h-11 min-w-11 flex-col items-center justify-center rounded-small border bg-surface px-1 text-metadata font-bold',
        style,
      )}
    >
      <Icon
        aria-hidden="true"
        size={20}
        strokeWidth={2.5}
        fill={state === 'BOOKED' ? 'currentColor' : 'none'}
      />
      <span>{code}</span>
      <span className="sr-only">{label}</span>
    </span>
  );
}
