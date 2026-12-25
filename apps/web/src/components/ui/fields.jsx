import { useCallback, useId, useLayoutEffect, useRef } from 'react';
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

export function Select({ options, children, ...props }) {
  return (
    <Field as="select" {...props}>
      {children ??
        options?.map((option) => (
          <option key={option.value} value={option.value} disabled={option.disabled}>
            {option.label}
          </option>
        ))}
    </Field>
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
