import { cn } from '../../lib/utils.js';

// Decorative only: place it inside a labeled role="status" loading region.
export function Skeleton({ className, ...props }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'block animate-pulse rounded-control bg-surface-elevated motion-reduce:animate-none',
        className,
      )}
      {...props}
    />
  );
}
