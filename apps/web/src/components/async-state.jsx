import { Button } from './ui/button.jsx';

export function LoadingState({ label = 'Đang tải dữ liệu…' }) {
  return (
    <p
      role="status"
      aria-live="polite"
      className="rounded-lg border border-border bg-surface p-6 text-muted"
    >
      {label}
    </p>
  );
}

export function EmptyState({ title = 'Chưa có dữ liệu', description }) {
  return (
    <section className="rounded-lg border border-border bg-surface p-6 text-center">
      <h2 className="font-bold">{title}</h2>
      {description && <p className="mt-2 text-sm text-muted">{description}</p>}
    </section>
  );
}

export function ErrorState({ message = 'Không thể tải dữ liệu.', onRetry }) {
  return (
    <div role="alert" className="rounded-lg border border-destructive bg-surface p-6">
      <p>{message}</p>
      {onRetry && (
        <Button variant="ghost" type="button" className="mt-3 underline" onClick={onRetry}>
          Thử lại
        </Button>
      )}
    </div>
  );
}
