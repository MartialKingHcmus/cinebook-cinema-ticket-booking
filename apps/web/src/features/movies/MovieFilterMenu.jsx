import { useEffect, useRef } from 'react';
import { Check, ChevronDown } from 'lucide-react';

export function MovieFilterMenu({
  label,
  triggerLabel,
  value,
  options = [],
  onChange,
  align = 'start',
  children,
}) {
  const ref = useRef(null);
  useEffect(() => {
    function outside(e) {
      if (e.target instanceof Node && !ref.current?.contains(e.target))
        ref.current?.removeAttribute('open');
    }
    function escape(e) {
      if (e.key === 'Escape' && ref.current?.open) {
        ref.current.removeAttribute('open');
        ref.current.querySelector('summary')?.focus();
      }
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, []);
  const choose = (next) => {
    onChange(next);
    ref.current?.removeAttribute('open');
    ref.current?.querySelector('summary')?.focus();
  };
  const active = Boolean(value && value !== 'releaseDate:default');
  return (
    <details
      ref={ref}
      name="cinebook-movie-filter"
      tabIndex={-1}
      className={
        'cine-filter-menu ' +
        (align === 'end'
          ? 'cine-filter-end'
          : align === 'end-on-mobile'
            ? 'cine-filter-mobile-end'
            : '')
      }
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget))
          e.currentTarget.removeAttribute('open');
      }}
    >
      <summary aria-label={label} data-selected={active || undefined}>
        <span>{triggerLabel || label}</span>
        <ChevronDown size={15} aria-hidden="true" />
      </summary>
      <div className="cine-filter-panel">
        <p>
          {label} · {children ? 'Giờ Việt Nam' : 'Chọn một'}
        </p>
        {children || (
          <div className="cine-filter-options">
            {options.map((opt) => (
              <button
                key={opt.value || 'all'}
                type="button"
                aria-pressed={value === opt.value}
                onClick={() => choose(opt.value)}
              >
                <span>{opt.label}</span>
                {value === opt.value && <Check size={16} aria-hidden="true" />}
              </button>
            ))}
          </div>
        )}
      </div>
    </details>
  );
}
