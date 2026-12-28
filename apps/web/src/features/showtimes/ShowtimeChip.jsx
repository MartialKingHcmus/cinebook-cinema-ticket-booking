import { Link } from 'react-router';
import { formatVietnamTime } from '../../lib/format.js';
import { UNAVAILABLE_REASON_LABELS } from './showtimes.api.js';

function formatHourMinuteVietnam(isoValue) {
  return formatVietnamTime(isoValue, {
    dateStyle: undefined,
    timeStyle: 'short',
  });
}

export function ShowtimeChip({ showtime, onSelectShowtime, selected, to }) {
  const startLabel = formatHourMinuteVietnam(showtime.startAt);
  const endLabel = formatHourMinuteVietnam(showtime.endAt);
  const destination = to ?? `/showtimes/${showtime.id}/seats`;
  const unavailableLabel = showtime.unavailableReason
    ? (UNAVAILABLE_REASON_LABELS[showtime.unavailableReason] ?? 'Không khả dụng')
    : 'Không khả dụng';

  const movieLabel = showtime.movieTitle ? `, ${showtime.movieTitle}` : '';
  const statusText = showtime.isBookable ? 'Đang mở bán' : unavailableLabel;

  const inner = (
    <>
      <span className="cine-showtime-hours">
        <strong>{startLabel}</strong>
        <span>đến {endLabel}</span>
      </span>
      <span className="cine-showtime-format">
        <strong>{showtime.format}</strong>
        {showtime.roomName ? `, ${showtime.roomName}` : ''}
      </span>
      <span className="cine-showtime-status">{statusText}</span>
    </>
  );

  if (!showtime.isBookable) {
    return (
      <div aria-disabled="true" className="cine-showtime-slot cine-showtime-unavailable">
        {inner}
      </div>
    );
  }

  const interactiveClasses = 'cine-showtime-slot cine-showtime-bookable';

  if (onSelectShowtime) {
    return (
      <button
        type="button"
        aria-pressed={selected}
        onClick={() => onSelectShowtime(showtime)}
        aria-label={`Chọn suất chiếu ${startLabel} đến ${endLabel}, định dạng ${showtime.format}, ${statusText}${movieLabel}`}
        className={interactiveClasses}
      >
        {inner}
      </button>
    );
  }

  return (
    <Link
      to={destination}
      aria-label={`Chọn ghế suất chiếu ${startLabel} đến ${endLabel}, định dạng ${showtime.format}, ${statusText}${movieLabel}`}
      className={interactiveClasses}
    >
      {inner}
    </Link>
  );
}
