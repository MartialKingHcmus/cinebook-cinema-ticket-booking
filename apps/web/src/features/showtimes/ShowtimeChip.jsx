import { Link } from 'react-router';
import { Clock } from 'lucide-react';
import { Badge } from '../../components/ui/feedback.jsx';
import { formatVietnamTime } from '../../lib/format.js';
import { UNAVAILABLE_REASON_LABELS } from './showtimes.api.js';

function formatHourMinuteVietnam(isoValue) {
  return formatVietnamTime(isoValue, {
    dateStyle: undefined,
    timeStyle: 'short',
  });
}

export function ShowtimeChip({ showtime, onSelectShowtime, to }) {
  const startLabel = formatHourMinuteVietnam(showtime.startAt);
  const endLabel = formatHourMinuteVietnam(showtime.endAt);
  const destination = to ?? `/showtimes/${showtime.id}/seats`;
  const unavailableLabel = showtime.unavailableReason
    ? (UNAVAILABLE_REASON_LABELS[showtime.unavailableReason] ?? 'Không khả dụng')
    : 'Không khả dụng';

  const statusText = showtime.isBookable ? 'Đang mở bán' : unavailableLabel;

  const inner = (
    <>
      <span className="inline-flex items-center gap-1.5 text-base font-semibold">
        <Clock aria-hidden="true" className="h-4 w-4" />
        <span>
          {startLabel} – {endLabel}
        </span>
      </span>
      <span className="flex items-center justify-between gap-2 text-metadata">
        <Badge className="px-1.5 py-0.5">{showtime.format}</Badge>
        <span
          className={showtime.isBookable ? 'font-medium text-primary' : 'text-disabled-foreground'}
        >
          {statusText}
        </span>
      </span>
    </>
  );

  if (!showtime.isBookable) {
    return (
      <div
        aria-disabled="true"
        className="flex min-h-14 min-w-[168px] flex-col justify-between gap-1.5 rounded-control border border-border bg-disabled-background px-3 py-2 text-left text-disabled-foreground"
      >
        {inner}
      </div>
    );
  }

  const interactiveClasses =
    'flex min-h-14 min-w-[168px] flex-col justify-between gap-1.5 rounded-control border border-border-interactive bg-surface px-3 py-2 text-left text-foreground transition-colors hover:border-primary hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus';

  if (onSelectShowtime) {
    return (
      <button
        type="button"
        onClick={() => onSelectShowtime(showtime)}
        aria-label={`Chọn suất chiếu ${startLabel} đến ${endLabel}, định dạng ${showtime.format}, ${statusText}`}
        className={interactiveClasses}
      >
        {inner}
      </button>
    );
  }

  return (
    <Link
      to={destination}
      aria-label={`Chọn ghế suất chiếu ${startLabel} đến ${endLabel}, định dạng ${showtime.format}, ${statusText}`}
      className={interactiveClasses}
    >
      {inner}
    </Link>
  );
}
