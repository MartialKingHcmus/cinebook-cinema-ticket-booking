import { formatVietnamDate } from '../../lib/format.js';
import { useEffect, useRef, useState } from 'react';
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, ChevronUp } from 'lucide-react';
import { cn } from '../../lib/utils.js';
import {
  dropdownControlClass,
  dropdownTextClass,
  dropdownArrowClass,
  dropdownMenuClass,
  dropdownOptionClass,
} from './movie-dropdown-styles.js';
import { dateKey, validMovieDate, toInputDate, parseInputDate } from './movie-editor-date.js';

const controlClass =
  'relative flex min-h-11 items-center rounded-control border border-border-interactive bg-surface text-foreground focus-within:ring-2 focus-within:ring-focus';
const textClass =
  'min-w-0 flex-1 bg-transparent px-3 py-2 text-sm placeholder:text-muted-foreground focus-visible:outline-none!';
const arrowClass =
  'grid h-11 w-9 shrink-0 place-items-center text-muted-foreground hover:bg-surface-hover hover:text-foreground disabled:opacity-50';
const popupClass =
  'absolute z-20 rounded-control border border-border bg-surface p-2 text-foreground shadow-lg';

function ControlField({ id, label, error, children, required = false }) {
  return (
    <div className="min-w-0 space-y-1">
      <label htmlFor={id} className="block text-small font-bold">
        {label}
        {required && (
          <span aria-hidden="true" className="ml-1 text-destructive after:content-['*']" />
        )}
      </label>
      {children}
      {error && (
        <p id={id + '-error'} className="text-small text-destructive">
          Lỗi: {error}
        </p>
      )}
    </div>
  );
}

function fieldError(id, error) {
  return {
    'aria-invalid': error ? true : undefined,
    'aria-describedby': error ? id + '-error' : undefined,
  };
}

export function MovieDurationField({ field, error }) {
  const id = 'admin-movie-duration';
  const nextValue = (delta) => {
    const current = Number(field.value);
    field.onChange(String(Math.max(1, Math.trunc(Number.isFinite(current) ? current : 0) + delta)));
  };
  return (
    <ControlField id={id} label="Thời lượng (phút)" error={error} required>
      <div className={cn(controlClass, error && 'border-destructive')}>
        <input
          {...field}
          id={id}
          type="number"
          required
          min={1}
          step={1}
          {...fieldError(id, error)}
          className={cn(
            textClass,
            '[appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none',
          )}
        />
        <div className="flex shrink-0 border-l border-border">
          <button
            type="button"
            aria-label="Giảm thời lượng"
            className={arrowClass}
            onClick={() => nextValue(-1)}
            disabled={Number(field.value) === 1}
          >
            <ChevronDown size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label="Tăng thời lượng"
            className={arrowClass}
            onClick={() => nextValue(1)}
          >
            <ChevronUp size={16} aria-hidden="true" />
          </button>
        </div>
      </div>
    </ControlField>
  );
}

const ageRatings = ['P', 'K', 'T13', 'T16', 'T18', 'C', 'Chưa phân loại'];

export function MovieAgeRatingField({ field, error }) {
  const id = 'admin-movie-age-rating';
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState(false);
  const [active, setActive] = useState(-1);
  const inputRef = useRef(null);
  const matches = filter
    ? ageRatings.filter((rating) =>
        rating.toLocaleLowerCase('vi').includes((field.value ?? '').toLocaleLowerCase('vi')),
      )
    : ageRatings;
  useEffect(() => {
    if (open && active >= 0)
      document.getElementById(id + '-option-' + active)?.scrollIntoView?.({ block: 'nearest' });
  }, [open, active, id]);
  function choose(value) {
    if (value) field.onChange(value);
    setOpen(false);
    setActive(-1);
  }
  return (
    <ControlField id={id} label="Phân loại độ tuổi" error={error}>
      <div
        className="relative"
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) {
            setOpen(false);
            setActive(-1);
            field.onBlur();
          }
        }}
      >
        <div className={cn(dropdownControlClass, error && 'border-destructive')}>
          <input
            {...field}
            ref={(el) => {
              field.ref(el);
              inputRef.current = el;
            }}
            id={id}
            type="text"
            autoComplete="off"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={open}
            aria-controls={open ? id + '-options' : undefined}
            aria-activedescendant={open && matches[active] ? id + '-option-' + active : undefined}
            {...fieldError(id, error)}
            placeholder="Chưa phân loại"
            className={dropdownTextClass}
            onClick={() => {
              setOpen(true);
              setFilter(false);
            }}
            onFocus={() => {
              setOpen(true);
              setFilter(false);
            }}
            onChange={(event) => {
              field.onChange(event);
              setOpen(true);
              setFilter(true);
              setActive(-1);
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'Escape' && open) {
                event.preventDefault();
                event.stopPropagation();
                setOpen(false);
                setActive(-1);
              } else if (event.key === 'Enter' && open) {
                event.preventDefault();
                choose(matches[active]);
              } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                setOpen(true);
                if (matches.length)
                  setActive((index) =>
                    event.key === 'ArrowDown'
                      ? (index + 1) % matches.length
                      : index <= 0
                        ? matches.length - 1
                        : index - 1,
                  );
              }
            }}
          />
          <button
            type="button"
            aria-label="Danh sách phân loại tuổi"
            aria-expanded={open}
            tabIndex={-1}
            className={dropdownArrowClass}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              inputRef.current?.focus();
              setFilter(false);
              setActive(-1);
              setOpen(!open);
            }}
          >
            <ChevronDown size={16} aria-hidden="true" className={open ? 'rotate-180' : ''} />
          </button>
        </div>
        {open && (
          <div
            id={id + '-options'}
            role="listbox"
            aria-label="Phân loại tuổi"
            className={dropdownMenuClass}
            onMouseDown={(event) => event.preventDefault()}
          >
            {matches.map((rating, index) => (
              <button
                key={rating}
                id={id + '-option-' + index}
                type="button"
                role="option"
                tabIndex={-1}
                aria-selected={active >= 0 ? index === active : rating === field.value}
                className={dropdownOptionClass}
                onClick={() => choose(rating)}
              >
                {rating}
              </button>
            ))}
            {!matches.length && (
              <p className="p-2 text-small text-muted-foreground">Giữ giá trị đã nhập.</p>
            )}
          </div>
        )}
      </div>
    </ControlField>
  );
}

export function MovieStatusDropdown({
  id,
  label,
  value,
  onChange,
  onBlur,
  controlRef,
  options,
  error,
  required = false,
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const selected = options.findIndex((option) => option.value === value);
  const highlighted = active >= 0 ? active : selected;
  const selectedOption = options[selected];

  useEffect(() => {
    if (open && highlighted >= 0)
      document
        .getElementById(id + '-option-' + highlighted)
        ?.scrollIntoView?.({ block: 'nearest' });
  }, [id, open, highlighted]);

  function close() {
    setOpen(false);
    setActive(-1);
  }

  function choose(index) {
    if (options[index]) onChange(options[index].value);
    close();
  }

  return (
    <ControlField id={id} label={label} error={error} required={required}>
      <div
        className="relative"
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) {
            close();
            onBlur?.();
          }
        }}
      >
        <button
          id={id}
          ref={controlRef}
          aria-required={required || undefined}
          type="button"
          role="combobox"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={open ? id + '-options' : undefined}
          aria-activedescendant={
            open && highlighted >= 0 ? id + '-option-' + highlighted : undefined
          }
          {...fieldError(id, error)}
          className={cn(
            dropdownControlClass,
            'text-left focus-visible:outline-none!',
            error && 'border-destructive',
          )}
          onClick={() => (open ? close() : setOpen(true))}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && open) {
              event.preventDefault();
              event.stopPropagation();
              close();
            } else if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              if (open) choose(highlighted);
              else setOpen(true);
            } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
              event.preventDefault();
              setOpen(true);
              const current = highlighted;
              setActive(
                event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? options.length - 1
                    : event.key === 'ArrowDown'
                      ? (current + 1) % options.length
                      : current <= 0
                        ? options.length - 1
                        : current - 1,
              );
            } else if (
              event.key.length === 1 &&
              !event.ctrlKey &&
              !event.altKey &&
              !event.metaKey
            ) {
              const index = options.findIndex((option) =>
                option.label.toLocaleLowerCase('vi').startsWith(event.key.toLocaleLowerCase('vi')),
              );
              if (index !== -1) {
                event.preventDefault();
                setOpen(true);
                setActive(index);
              }
            }
          }}
        >
          <span className={cn(dropdownTextClass, 'truncate')}>
            {selectedOption?.label ?? 'Chọn trạng thái'}
          </span>
          <span className={dropdownArrowClass} aria-hidden="true">
            <ChevronDown size={16} className={open ? 'rotate-180' : ''} />
          </span>
        </button>
        {open && (
          <div
            id={id + '-options'}
            role="listbox"
            aria-label={label}
            className={dropdownMenuClass}
            onMouseDown={(event) => event.preventDefault()}
          >
            {options.map((option, index) => (
              <button
                key={option.value}
                id={id + '-option-' + index}
                type="button"
                role="option"
                tabIndex={-1}
                aria-selected={highlighted === index}
                className={dropdownOptionClass}
                onClick={() => choose(index)}
              >
                {option.label}
              </button>
            ))}
          </div>
        )}
      </div>
    </ControlField>
  );
}

const vnToday = () => {
  const parts = new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  return ['year', 'month', 'day']
    .map((name) => parts.find((part) => part.type === name).value)
    .join('-');
};

const viDate = (date) => formatVietnamDate(date, { dateStyle: 'full' });
const monthTitle = (date) => 'Tháng ' + (date.getUTCMonth() + 1) + ' / ' + date.getUTCFullYear();
const daysInMonth = (date) => {
  const last = new Date(date);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  return last.getUTCDate();
};

export function MovieReleaseDateField({ field, error }) {
  const id = 'admin-movie-release-date';
  const [cursor, setCursor] = useState(() =>
    validMovieDate(field.value) ? field.value : vnToday(),
  );
  const [open, setOpen] = useState(false);
  const inputRef = useRef(null);
  const popupRef = useRef(null);
  const date = new Date(cursor + 'T00:00:00Z');
  const start = new Date(date);
  start.setUTCDate(1);
  const padding = (start.getUTCDay() + 6) % 7;
  const today = vnToday();

  useEffect(() => {
    if (open) {
      popupRef.current?.querySelector('[data-active-date="true"]')?.focus({ preventScroll: true });
      popupRef.current?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [open, cursor]);
  const showCalendar = () => {
    setCursor(validMovieDate(field.value) ? field.value : today);
    setOpen(true);
  };
  const close = () => {
    setOpen(false);
    inputRef.current?.focus();
  };
  function select(value) {
    field.onChange(value);
    close();
  }
  function shift(days) {
    const target = new Date(date);
    target.setUTCDate(date.getUTCDate() + days);
    if (target.getUTCFullYear() >= 1 && target.getUTCFullYear() <= 9999) setCursor(dateKey(target));
  }
  function shiftMonth(months) {
    const target = new Date(date);
    target.setUTCDate(1);
    target.setUTCMonth(target.getUTCMonth() + months);
    if (target.getUTCFullYear() < 1 || target.getUTCFullYear() > 9999) return;
    target.setUTCDate(Math.min(date.getUTCDate(), daysInMonth(target)));
    setCursor(dateKey(target));
  }

  return (
    <ControlField id={id} label="Ngày khởi chiếu" error={error}>
      <div
        className="relative"
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) {
            setOpen(false);
            field.onBlur();
          }
        }}
      >
        <div className={cn(controlClass, error && 'border-destructive')}>
          <input
            {...field}
            ref={(el) => {
              field.ref(el);
              inputRef.current = el;
            }}
            id={id}
            type="text"
            autoComplete="off"
            placeholder="dd/mm/yyyy"
            value={toInputDate(field.value)}
            {...fieldError(id, error)}
            className={textClass}
            onChange={(event) => field.onChange(parseInputDate(event.target.value))}
            onKeyDown={(event) => {
              if (event.altKey && event.key === 'ArrowDown') {
                event.preventDefault();
                showCalendar();
              }
            }}
          />
          <button
            type="button"
            aria-label="Mở lịch khởi chiếu"
            aria-haspopup="dialog"
            aria-expanded={open}
            aria-controls={open ? id + '-calendar' : undefined}
            className={arrowClass}
            onClick={() => (open ? close() : showCalendar())}
          >
            <CalendarDays size={18} aria-hidden="true" />
          </button>
        </div>
        {open && (
          <div
            ref={popupRef}
            id={id + '-calendar'}
            role="dialog"
            aria-label="Lịch khởi chiếu"
            className={cn(popupClass, 'right-0 top-full w-[min(19rem,calc(100vw-4rem))] space-y-2')}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                close();
              }
            }}
          >
            <div className="flex items-center justify-between gap-1">
              <button
                type="button"
                aria-label="Tháng trước"
                className={arrowClass}
                onClick={() => shiftMonth(-1)}
              >
                <ChevronLeft size={17} aria-hidden="true" />
              </button>
              <span aria-live="polite" className="text-small font-bold">
                {monthTitle(date)}
              </span>
              <button
                type="button"
                aria-label="Tháng sau"
                className={arrowClass}
                onClick={() => shiftMonth(1)}
              >
                <ChevronRight size={17} aria-hidden="true" />
              </button>
            </div>
            <div className="grid grid-cols-7 gap-0.5 text-center">
              {['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'].map((day) => (
                <span key={day} className="pb-1 text-small font-bold text-muted-foreground">
                  {day}
                </span>
              ))}
              {Array.from({ length: padding }, (_, index) => (
                <span key={'blank-' + index} aria-hidden="true" />
              ))}
              {Array.from({ length: daysInMonth(date) }, (_, index) => {
                const day = new Date(start);
                day.setUTCDate(index + 1);
                const value = dateKey(day);
                return (
                  <button
                    key={value}
                    type="button"
                    tabIndex={value === cursor ? 0 : -1}
                    data-active-date={value === cursor}
                    aria-label={viDate(day)}
                    aria-pressed={field.value === value}
                    aria-current={value === today ? 'date' : undefined}
                    className="min-h-9 rounded-control text-sm hover:bg-surface-hover aria-pressed:bg-primary aria-pressed:text-primary-foreground aria-[current=date]:font-bold"
                    onClick={() => select(value)}
                    onKeyDown={(event) => {
                      const offsets = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
                      if (event.key in offsets) {
                        event.preventDefault();
                        shift(offsets[event.key]);
                      } else if (event.key === 'PageUp' || event.key === 'PageDown') {
                        event.preventDefault();
                        shiftMonth((event.key === 'PageUp' ? -1 : 1) * (event.shiftKey ? 12 : 1));
                      } else if (event.key === 'Home' || event.key === 'End') {
                        event.preventDefault();
                        const weekDay = (date.getUTCDay() + 6) % 7;
                        shift(event.key === 'Home' ? -weekDay : 6 - weekDay);
                      }
                    }}
                  >
                    {index + 1}
                  </button>
                );
              })}
            </div>
            <div className="flex justify-between border-t border-border pt-1">
              <button
                type="button"
                className="min-h-11 rounded-control px-2 text-small text-muted-foreground hover:bg-surface-hover"
                onClick={() => select('')}
              >
                Bỏ chọn
              </button>
              <button
                type="button"
                className="min-h-11 rounded-control px-2 text-small font-bold text-primary hover:bg-surface-hover"
                onClick={() => select(today)}
              >
                Hôm nay
              </button>
            </div>
          </div>
        )}
      </div>
    </ControlField>
  );
}
