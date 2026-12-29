import { cn } from '../../lib/utils.js';

export function Table({ label, className, children, compact, ...props }) {
  return (
    <div
      role="region"
      aria-label={label}
      tabIndex={0}
      className={cn(
        'max-w-full overflow-x-auto rounded-control focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus',
        compact && 'cine-admin-table-region',
      )}
    >
      <table
        {...props}
        role={compact ? 'table' : props.role}
        className={cn(
          'w-full border-collapse text-left text-sm text-foreground',
          compact && 'cine-admin-compact-table',
          className,
        )}
      >
        {children}
      </table>
    </div>
  );
}

export function TableCaption({ className, ...props }) {
  return (
    <caption
      className={cn('mb-2 text-left text-small text-muted-foreground', className)}
      {...props}
    />
  );
}

export function TableHeader({ className, ...props }) {
  return <thead className={cn('border-b border-border', className)} {...props} />;
}

export function TableBody({ className, ...props }) {
  return <tbody className={className} {...props} />;
}

export function TableRow({ className, ...props }) {
  return <tr className={cn('border-b border-border last:border-b-0', className)} {...props} />;
}

export function TableHead({ className, scope = 'col', ...props }) {
  return <th scope={scope} className={cn('p-3 font-bold', className)} {...props} />;
}

export function TableCell({ className, ...props }) {
  return <td className={cn('p-3 align-top', className)} {...props} />;
}
