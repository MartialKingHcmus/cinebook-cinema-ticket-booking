import { Check, ChevronDown } from 'lucide-react';
import {
  Children,
  Fragment,
  isValidElement,
  useCallback,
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
  const labelId = controlId + '-label';
  const valueId = controlId + '-value';
  const listboxId = controlId + '-options';
  const wrapperRef = useRef(null);
  const triggerRef = useRef(null);
  const selectRef = useRef(null);
  const listboxRef = useRef(null);
  const [activeOptionIndex, setActiveOptionIndex] = useState(-1);
  const [open, setOpen] = useState(false);

  const parsedOptions = useMemo(() => parseSelectOptions(options, children), [options, children]);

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

  const currentValue = isControlled ? String(value ?? '') : uncontrolledValue;
  const selectedOption =
    parsedOptions.find((opt) => opt.value === currentValue) ?? parsedOptions[0] ?? null;
  const valueLabel = selectedOption ? selectedOption.label : 'Chọn một mục…';
  const fieldName = ariaLabel || (typeof label === 'string' ? label : '');
  const labelledBy = !fieldName && label ? labelId : undefined;

  useLayoutEffect(() => {
    const popup = listboxRef.current;
    const trigger = triggerRef.current;
    if (!open || disabled || !popup || !trigger) return;

    const topLayer = typeof popup.showPopover === 'function';
    if (topLayer) {
      popup.setAttribute('popover', 'manual');
      popup.showPopover();
    }

    function placePopup() {
      if (!topLayer) return;
      const rect = trigger.getBoundingClientRect();
      const visual = window.visualViewport;
      const viewportTop = visual?.offsetTop ?? 0;
      const viewportBottom = viewportTop + (visual?.height ?? window.innerHeight);
      const viewportLeft = visual?.offsetLeft ?? 0;
      const viewportWidth = visual?.width ?? window.innerWidth;
      const width = Math.min(rect.width, viewportWidth - 16);
      const below = viewportBottom - rect.bottom - 12;
      const above = rect.top - viewportTop - 12;
      const upward = below < 200 && above > below;
      Object.assign(popup.style, {
        position: 'fixed',
        inset: 'auto',
        margin: '0',
        left:
          Math.max(
            viewportLeft + 8,
            Math.min(rect.left, viewportLeft + viewportWidth - width - 8),
          ) + 'px',
        top: upward ? 'auto' : rect.bottom + 6 + 'px',
        bottom: upward ? window.innerHeight - rect.top + 6 + 'px' : 'auto',
        width: width + 'px',
        maxHeight: Math.max(0, Math.min(256, upward ? above : below)) + 'px',
      });
    }

    placePopup();
    const selected = popup.querySelector('[role="option"][aria-selected="true"]:not(:disabled)');
    const first = popup.querySelector('[role="option"]:not(:disabled)');
    const focusTarget = selected ?? first ?? popup;
    focusTarget.focus({ preventScroll: true });
    if (focusTarget !== popup) {
      popup.scrollTop =
        focusTarget.offsetTop - popup.clientHeight / 2 + focusTarget.offsetHeight / 2;
    }

    function handleOutside(event) {
      if (!wrapperRef.current?.contains(event.target)) setOpen(false);
    }

    document.addEventListener('pointerdown', handleOutside);
    window.addEventListener('resize', placePopup);
    window.addEventListener('scroll', placePopup, true);
    window.visualViewport?.addEventListener('resize', placePopup);
    window.visualViewport?.addEventListener('scroll', placePopup);
    return () => {
      document.removeEventListener('pointerdown', handleOutside);
      window.removeEventListener('resize', placePopup);
      window.removeEventListener('scroll', placePopup, true);
      window.visualViewport?.removeEventListener('resize', placePopup);
      window.visualViewport?.removeEventListener('scroll', placePopup);
      if (topLayer && popup.matches(':popover-open')) popup.hidePopover();
    };
  }, [open, disabled, currentValue]);

  function openMenu() {
    setOpen(true);
  }

  function closeMenuAndFocusTrigger() {
    setOpen(false);
    triggerRef.current?.focus();
  }

  function handleListboxKeyDown(event) {
    const enabled = [...listboxRef.current.querySelectorAll('[role="option"]:not(:disabled)')];
    const index = enabled.indexOf(event.target);

    if (event.key === 'Tab' && event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      closeMenuAndFocusTrigger();
      return;
    }

    if (event.key === 'Tab') {
      closeMenuAndFocusTrigger();
      return;
    }

    if (event.key === 'Enter' || event.key === ' ') {
      if (index >= 0) {
        event.preventDefault();
        enabled[index].click();
      }
      return;
    }

    let nextIndex;
    switch (event.key) {
      case 'ArrowDown':
        nextIndex = Math.min(index + 1, enabled.length - 1);
        break;
      case 'ArrowUp':
        nextIndex = index < 0 ? enabled.length - 1 : Math.max(index - 1, 0);
        break;
      case 'Home':
        nextIndex = 0;
        break;
      case 'End':
        nextIndex = enabled.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    enabled[nextIndex]?.focus();
  }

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
    closeMenuAndFocusTrigger();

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
    <div
      ref={wrapperRef}
      className="relative min-w-0 space-y-1"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(event) => {
        if (open && event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          closeMenuAndFocusTrigger();
        }
      }}
    >
      {label && (
        <Label
          id={labelId}
          htmlFor={controlId}
          onClick={(event) => {
            event.preventDefault();
            triggerRef.current?.focus();
          }}
        >
          {label}
        </Label>
      )}

      {/* The visible combobox represents the field; the native select owns the form value. */}
      <select
        {...props}
        ref={setSelectRef}
        id={controlId}
        tabIndex={-1}
        aria-hidden="true"
        disabled={disabled}
        value={isControlled ? value : undefined}
        defaultValue={!isControlled ? defaultValue : undefined}
        onChange={handleNativeChange}
        onBlur={onBlur}
        onFocus={() => triggerRef.current?.focus()}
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
        role="combobox"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open && !disabled}
        aria-controls={open && !disabled ? listboxId : undefined}
        aria-label={fieldName ? fieldName + ': ' + valueLabel : undefined}
        aria-labelledby={labelledBy ? labelledBy + ' ' + valueId : undefined}
        aria-describedby={references || undefined}
        aria-invalid={error ? true : invalid}
        onClick={() => {
          if (open) closeMenuAndFocusTrigger();
          else openMenu();
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            openMenu();
          }
        }}
        className={cn(
          'flex min-h-11 w-full items-center justify-between gap-2 rounded-control border border-border-interactive bg-surface px-3 py-2 text-left text-sm text-foreground transition-colors hover:border-primary/70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed disabled:border-disabled-foreground disabled:bg-disabled-background disabled:text-disabled-foreground aria-invalid:border-destructive',
          open && 'border-primary ring-2 ring-primary/25',
          className,
        )}
      >
        <span id={valueId} className="truncate">
          {valueLabel}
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
          ref={listboxRef}
          id={listboxId}
          role="listbox"
          tabIndex={-1}
          aria-label={fieldName || (!labelledBy ? 'Danh sách lựa chọn' : undefined)}
          aria-labelledby={labelledBy}
          onKeyDown={handleListboxKeyDown}
          className="absolute inset-x-0 top-full z-50 mt-1.5 max-h-64 overflow-y-auto overscroll-contain rounded-xl border border-border-interactive bg-surface p-1.5 text-foreground shadow-2xl"
          style={{ backgroundColor: 'var(--surface)' }}
        >
          {parsedOptions.length === 0 ? (
            <div className="px-3 py-2 text-xs text-muted-foreground">Không có lựa chọn nào.</div>
          ) : (
            parsedOptions.map((opt, index) => {
              const isSelected = opt.value === currentValue;
              return (
                <button
                  key={`${opt.value}-${opt.label}`}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  tabIndex={activeOptionIndex === index && !opt.disabled ? 0 : -1}
                  disabled={opt.disabled}
                  onFocus={() => setActiveOptionIndex(index)}
                  onClick={() => handlePickOption(opt.value)}
                  className={cn(
                    'flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-focus disabled:cursor-not-allowed disabled:opacity-50',
                    isSelected
                      ? 'bg-primary/20 font-semibold text-foreground'
                      : 'text-foreground/90 hover:bg-primary/10 hover:text-foreground',
                  )}
                >
                  <span className="min-w-0 wrap-anywhere">{opt.label}</span>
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
