import { Info } from 'lucide-react';
import { cn } from '../../lib/utils.js';

export function Card({ className, ...props }) {
  return (
    <div
      className={cn(
        'rounded-control border border-border bg-surface p-4 text-foreground',
        className,
      )}
      {...props}
    />
  );
}
export function Badge({ className, ...props }) {
  return (
    <span
      className={cn(
        'inline-flex rounded-small bg-secondary-background px-2 py-1 text-metadata font-bold text-secondary-foreground',
        className,
      )}
      {...props}
    />
  );
}

// Keep mounted so a change in message is announced once.
export function Toast({ message }) {
  return (
    <div role="status" aria-atomic="true" className="mx-auto max-w-lg wrap-anywhere">
      {message && (
        <Card className="flex items-start gap-2 wrap-anywhere shadow-[var(--elevation-overlay)]">
          <Info aria-hidden="true" className="shrink-0" />
          {message}
        </Card>
      )}
    </div>
  );
}
