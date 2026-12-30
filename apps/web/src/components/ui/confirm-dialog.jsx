import { Button } from './button.jsx';
import { Dialog } from './overlay.jsx';

export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  description,
  confirmLabel = 'Xác nhận',
  cancelLabel = 'Hủy',
  loading = false,
  disabled = false,
  variant = 'destructive',
  returnFocusRef,
  hideHeaderClose = false,
}) {
  return (
    <Dialog
      open={open}
      onClose={() => {
        if (!loading) onClose?.();
      }}
      title={title}
      busy={loading}
      returnFocusRef={returnFocusRef}
      hideHeaderClose={hideHeaderClose}
    >
      <p className="text-foreground">{description}</p>
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" disabled={loading} onClick={onClose}>
          {cancelLabel}
        </Button>
        <Button
          type="button"
          variant={variant}
          loading={loading}
          disabled={disabled}
          onClick={onConfirm}
        >
          {loading ? 'Đang xử lý…' : confirmLabel}
        </Button>
      </div>
    </Dialog>
  );
}
