import { Button } from './button.jsx';

export function Pagination({
  page,
  totalPages,
  onPageChange,
  disabled = false,
  label = 'Phân trang',
}) {
  const pageCount = Number.isInteger(totalPages) && totalPages > 0 ? totalPages : 1;
  const currentPage = Number.isInteger(page) ? Math.min(Math.max(page, 1), pageCount) : 1;
  const canGoBack = currentPage > 1 && !disabled;
  const canGoForward = currentPage < pageCount && !disabled;

  return (
    <nav aria-label={label} className="flex flex-wrap items-center justify-between gap-3">
      <Button
        type="button"
        variant="outline"
        aria-label="Trang trước"
        disabled={!canGoBack}
        onClick={() => onPageChange?.(currentPage - 1)}
      >
        Trước
      </Button>
      <p aria-live="polite" className="text-small text-foreground">
        Trang {currentPage} / {pageCount}
      </p>
      <Button
        type="button"
        variant="outline"
        aria-label="Trang sau"
        disabled={!canGoForward}
        onClick={() => onPageChange?.(currentPage + 1)}
      >
        Sau
      </Button>
    </nav>
  );
}
