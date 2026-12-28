import { Minus, Plus } from 'lucide-react';

export function RoomDimensionField({
  id,
  label,
  value,
  onChange,
  onBlur,
  name,
  ref,
  error,
  disabled = false,
  min = 0,
  max = 50,
}) {
  const count = Number(value);
  const changeBy = (delta) => {
    const current = Number.isFinite(count) ? Math.trunc(count) : min;
    onChange(String(Math.min(max, Math.max(min, current + delta))));
  };
  const step = (delta, Icon, verb) => (
    <button
      type="button"
      aria-label={verb + ' ' + label.toLocaleLowerCase('vi')}
      aria-controls={id}
      disabled={disabled || (delta < 0 ? count <= min : count >= max)}
      onClick={() => changeBy(delta)}
      className="grid size-11 shrink-0 place-items-center rounded-control text-muted-foreground hover:bg-surface-hover hover:text-foreground disabled:opacity-40"
    >
      <Icon size={17} aria-hidden="true" />
    </button>
  );
  return (
    <div className="min-w-0 space-y-1">
      <label htmlFor={id} className="block text-small font-bold">
        {label}
      </label>
      <div
        className={
          'flex min-h-11 items-center rounded-control border bg-surface focus-within:ring-2 focus-within:ring-focus ' +
          (error ? 'border-destructive' : 'border-border-interactive')
        }
      >
        {step(-1, Minus, 'Giảm')}
        <input
          id={id}
          ref={ref}
          name={name}
          type="number"
          min={min}
          max={max}
          step={1}
          inputMode="numeric"
          disabled={disabled}
          value={value ?? ''}
          onChange={(event) => onChange(event.target.value)}
          onBlur={onBlur}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? id + '-error' : undefined}
          className="min-w-0 flex-1 [appearance:textfield] bg-transparent py-2 text-center tabular-nums text-foreground focus-visible:outline-none! [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
        />
        {step(1, Plus, 'Tăng')}
      </div>
      {error && (
        <p id={id + '-error'} className="text-small text-destructive">
          Lỗi: {error}
        </p>
      )}
    </div>
  );
}
