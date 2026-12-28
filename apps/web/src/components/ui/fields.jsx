import { Check, ChevronDown } from 'lucide-react';
import {
  Children,
  Fragment,
  isValidElement,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { cn } from '../../lib/utils.js';

export function Label({ className, ...props }) {
  return <label className={cn('block text-small font-bold', className)} {...props} />;
}

function Field({
  as: Control,
  label,
  id,
  description,
  error,
  className,
  'aria-describedby': describedBy,
  'aria-invalid': invalid,
  ...props
}) {
  const generated = useId();
  const controlId = id || generated;
  const references = [
    describedBy,
    description && controlId + '-hint',
    error && controlId + '-error',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <div className="min-w-0 space-y-1">
      <Label htmlFor={controlId}>{label}</Label>
      <Control
        {...props}
        id={controlId}
        aria-invalid={error ? true : invalid}
        aria-describedby={references || undefined}
        className={cn(
          'block min-h-11 w-full rounded-control border border-border-interactive bg-surface px-3 py-2 text-foreground placeholder:text-muted-foreground [&[readonly]]:bg-surface-elevated disabled:cursor-not-allowed disabled:border-disabled-foreground disabled:bg-disabled-background disabled:text-disabled-foreground aria-invalid:border-destructive',
          className,
        )}
      />
      {description && (
        <p className="text-small text-muted-foreground" id={controlId + '-hint'}>
          {description}
        </p>
      )}
      {error && (
        <p className="text-small text-destructive" id={controlId + '-error'}>
          Lỗi: {error}
        </p>
      )}
    </div>
  );
}

export function Input(props) {
  return <Field {...props} as="input" />;
}
export function Textarea(props) {
  return <Field rows={4} {...props} as="textarea" />;
}

function flattenOptionText(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(flattenOptionText).join('');
  if (isValidElement(node)) return flattenOptionText(node.props?.children);
  return '';
}

function parseSelectOptions(optionsProp, children) {
  if (Array.isArray(optionsProp)) {
    return optionsProp.map((option) => ({
      value: String(option.value ?? ''),
      label: String(option.label ?? option.value ?? ''),
      disabled: Boolean(option.disabled),
    }));
  }
  const collected = [];
  function walk(nodes) {
    Children.forEach(nodes, (child) => {
      if (!isValidElement(child)) return;
      if (child.type === Fragment || child.type === 'optgroup') {
        walk(child.props?.children);
        return;
      }
      if (child.type === 'option') {
        const label = flattenOptionText(child.props?.children);
        collected.push({
          value: String(child.props?.value ?? label),
          label,
          disabled: Boolean(child.props?.disabled),
        });
      }
    });
  }
  walk(children);
  return collected;
}

export function Select({
  label,
  id,
  description,
  error,
  className,
  options,
  children,
  value,
  defaultValue,
  onChange,
  onBlur,
  disabled,
  ref: forwardedRef,
  'aria-describedby': describedBy,
  'aria-invalid': invalid,
  'aria-label': ariaLabel,
  ...props
}) {
  const generated = useId();
  const controlId = id || generated;
  const wrapperRef = useRef(null);
  const triggerRef = useRef(null);
  const selectRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [openUpward, setOpenUpward] = useState(false);

  const parsedOptions = useMemo(
    () => parseSelectOptions(options, children),
    [options, children],
  );

  const isControlled = value !== undefined;
  const [uncontrolledValue, setUncontrolledValue] = useState(() =>
    defaultValue !== undefined ? String(defaultValue) : (parsedOptions[0]?.value ?? ''),
  );

  const setSelectRef = useCallback(
    (node) => {
      selectRef.current = node;
      if (typeof forwardedRef === 'function') forwardedRef(node);
      else if (forwardedRef && typeof forwardedRef === 'object' && 'current' in forwardedRef) {
        forwardedRef.current = node;
      }
    },
    [forwardedRef],
  );

  // Keep uncontrolled display synced when react-hook-form calls reset() or setValue()
  useLayoutEffect(() => {
    if (isControlled) return;
    const domVal = selectRef.current?.value;
    if (domVal !== undefined && domVal !== uncontrolledValue) {
      setUncontrolledValue(domVal);
    }
  }, [isControlled, parsedOptions, uncontrolledValue]);

  useEffect(() => {
    if (!open) return;
    function handleOutside(event) {
      if (wrapperRef.current && !wrapperRef.current.contains(event.target)) {
        setOpen(false);
      }
    }
    function handleEscape(event) {
      if (event.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    }
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [open]);

  const currentValue = isControlled ? String(value ?? '') : uncontrolledValue;
  const selectedOption =
    parsedOptions.find((opt) => opt.value === currentValue) ?? parsedOptions[0] ?? null;

  function handleNativeChange(event) {
    if (!isControlled) {
      setUncontrolledValue(event.target.value);
    }
    onChange?.(event);
  }

  function handlePickOption(nextValue) {
    if (disabled) return;
    if (!isControlled) {
      setUncontrolledValue(nextValue);
    }
    setOpen(false);
    triggerRef.current?.focus();

    const selectEl = selectRef.current;
    if (selectEl) {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
      if (setter) setter.call(selectEl, nextValue);
      else selectEl.value = nextValue;
      selectEl.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  const references = [
    describedBy,
    description && controlId + '-hint',
    error && controlId + '-error',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div ref={wrapperRef} className="relative min-w-0 space-y-1">
      {label ? <Label htmlFor={controlId}>{label}</Label> : null}

      {/* Native select preserved (sr-only) for form registration, accessibility & tests */}
      <select
        {...props}
        ref={setSelectRef}
        id={controlId}
        tabIndex={-1}
        disabled={disabled}
        value={isControlled ? value : undefined}
        defaultValue={!isControlled ? defaultValue : undefined}
        onChange={handleNativeChange}
        onBlur={onBlur}
        aria-label={ariaLabel}
        aria-invalid={error ? true : invalid}
        aria-describedby={references || undefined}
        className="sr-only"
      >
        {children ??
          options?.map((option) => (
            <option key={option.value} value={option.value} disabled={option.disabled}>
              {option.label}
            </option>
          ))}
      </select>

      {/* Cinebook themed dropdown trigger */}
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-invalid={error ? true : invalid}
        onClick={() => {
          if (disabled) return;
          setOpen((prev) => {
            const next = !prev;
            if (next && triggerRef.current) {
              const rect = triggerRef.current.getBoundingClientRect();
              const spaceBelow = window.innerHeight - rect.bottom;
              const spaceAbove = rect.top;
              setOpenUpward(spaceBelow < 240 && spaceAbove > spaceBelow);
            }
            return next;
          });
        }}
        onKeyDown={(event) => {
          if (disabled) return;
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (triggerRef.current) {
              const rect = triggerRef.current.getBoundingClientRect();
              const spaceBelow = window.innerHeight - rect.bottom;
              const spaceAbove = rect.top;
              setOpenUpward(spaceBelow < 240 && spaceAbove > spaceBelow);
            }
            setOpen(true);
          }
        }}
        className={cn(
          'flex min-h-11 w-full items-center justify-between gap-2 rounded-control border border-border-interactive bg-surface px-3 py-2 text-left text-sm text-foreground transition-colors hover:border-primary/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed disabled:border-disabled-foreground disabled:bg-disabled-background disabled:text-disabled-foreground aria-invalid:border-destructive',
          open && 'border-primary ring-2 ring-primary/25',
          className,
        )}
      >
        <span className="truncate">
          {selectedOption ? selectedOption.label : 'Chọn một mục…'}
        </span>
        <ChevronDown
          className={cn(
            'h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-150',
            open && 'rotate-180 text-primary',
          )}
          aria-hidden="true"
        />
      </button>

      {/* Cinebook themed dropdown popover */}
      {open && !disabled && (
        <div
          role="listbox"
          aria-label={ariaLabel || (typeof label === 'string' ? label : 'Danh sách lựa chọn')}
          className={cn(
            'absolute left-0 right-0 z-50 max-h-64 overflow-y-auto rounded-xl border border-border-interactive bg-surface p-1.5 shadow-2xl',
            openUpward ? 'bottom-full mb-1.5' : 'top-full mt-1.5',
          )}
          style={{ backgroundColor: 'var(--surface)' }}
        >
          {parsedOptions.length === 0 ? (
            <div className="px-3 py-2 text-xs text-muted-foreground">Không có lựa chọn nào.</div>
          ) : (
            parsedOptions.map((opt) => {
              const isSelected = opt.value === currentValue;
              return (
                <button
                  key={`${opt.value}-${opt.label}`}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  disabled={opt.disabled}
                  onClick={() => handlePickOption(opt.value)}
                  className={cn(
                    'flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-50',
                    isSelected
                      ? 'bg-primary/20 font-semibold text-foreground'
                      : 'text-foreground/90 hover:bg-primary/10 hover:text-foreground',
                  )}
                >
                  <span className="truncate">{opt.label}</span>
                  {isSelected && (
                    <Check className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                  )}
                </button>
              );
            })
          )}
        </div>
      )}

      {description && (
        <p className="text-small text-muted-foreground" id={controlId + '-hint'}>
          {description}
        </p>
      )}
      {error && (
        <p className="text-small text-destructive" id={controlId + '-error'}>
          Lỗi: {error}
        </p>
      )}
    </div>
  );
}

export function Checkbox({
  id,
  label,
  description,
  error,
  className,
  indeterminate = false,
  ref: forwardedRef,
  ...props
}) {
  const generated = useId();
  const controlId = id || generated;
  const inputRef = useRef(null);
  const setInputRef = useCallback(
    (node) => {
      inputRef.current = node;
      if (typeof forwardedRef === 'function') forwardedRef(node);
      else if (forwardedRef && typeof forwardedRef === 'object' && 'current' in forwardedRef) {
        forwardedRef.current = node;
      }
    },
    [forwardedRef],
  );
  useLayoutEffect(() => {
    if (inputRef.current) inputRef.current.indeterminate = Boolean(indeterminate);
  }, [indeterminate]);
  const references = [description && controlId + '-hint', error && controlId + '-error']
    .filter(Boolean)
    .join(' ');
  return (
    <div className="min-w-0 space-y-1">
      <label htmlFor={controlId} className="flex min-h-11 items-center gap-3 text-foreground">
        <input
          {...props}
          ref={setInputRef}
          id={controlId}
          type="checkbox"
          aria-checked={indeterminate ? 'mixed' : undefined}
          aria-invalid={error ? true : undefined}
          aria-describedby={references || undefined}
          className={cn(
            'size-5 shrink-0 rounded border-border-interactive accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed disabled:opacity-70',
            className,
          )}
        />
        <span>{label}</span>
      </label>
      {description ? (
        <p className="pl-8 text-small text-muted-foreground" id={controlId + '-hint'}>
          {description}
        </p>
      ) : null}
      {error ? (
        <p className="pl-8 text-small text-destructive" id={controlId + '-error'}>
          Lỗi: {error}
        </p>
      ) : null}
    </div>
  );
}
