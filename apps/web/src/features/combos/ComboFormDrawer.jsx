import { useEffect, useState } from 'react';
import { useFieldArray, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Button } from '../../components/ui/button.jsx';
import { Input, Select, Textarea } from '../../components/ui/fields.jsx';
import { Dialog } from '../../components/ui/overlay.jsx';
import { isSafeComboImageUrl } from './combos.api.js';
import {
  COMBO_IMAGE_OPTIONS,
  COMBO_STATUS_OPTIONS,
  DEFAULT_COMBO_FORM_VALUES,
  PG_INT32_MAX,
  applyComboServerErrors,
  comboFormSchema,
  toComboFormValues,
} from './combo-form.schema.js';

export function ComboFormDrawer({
  open,
  mode = 'create',
  initialCombo = null,
  submitting = false,
  onClose,
  onSubmit,
  returnFocusRef,
}) {
  const [formError, setFormError] = useState('');
  const isEdit = mode === 'edit';

  const form = useForm({
    resolver: zodResolver(comboFormSchema),
    defaultValues: DEFAULT_COMBO_FORM_VALUES,
  });

  const { fields, append, remove } = useFieldArray({
    control: form.control,
    name: 'items',
  });

  useEffect(() => {
    if (!open) return;
    setFormError('');
    form.reset(isEdit ? toComboFormValues(initialCombo) : DEFAULT_COMBO_FORM_VALUES);
  }, [open, isEdit, initialCombo, form]);

  const descriptionValue = form.watch('description') ?? '';
  const imageUrlValue = form.watch('imageUrl') ?? '';
  const itemsArrayError =
    form.formState.errors.items?.root?.message ??
    (typeof form.formState.errors.items?.message === 'string'
      ? form.formState.errors.items.message
      : undefined);

  function handleClose() {
    if (submitting) return;
    setFormError('');
    onClose?.();
  }

  async function handleValidSubmit(values) {
    setFormError('');
    const payload = {
      name: values.name,
      description: values.description ? values.description : null,
      priceVnd: values.priceVnd,
      imageUrl: values.imageUrl ? values.imageUrl : null,
      status: values.status,
      items: values.items.map((item) => ({
        itemName: item.itemName,
        quantity: item.quantity,
      })),
    };
    try {
      await onSubmit(payload);
    } catch (err) {
      const mapped = applyComboServerErrors(err, form.setError);
      if (!mapped) {
        setFormError(err?.message || 'Không thể lưu combo. Vui lòng thử lại.');
      }
    }
  }

  const showPreview = isSafeComboImageUrl(imageUrlValue);

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      title={isEdit ? 'Chỉnh sửa combo' : 'Tạo combo mới'}
      returnFocusRef={returnFocusRef}
    >
      <form noValidate className="space-y-4" onSubmit={form.handleSubmit(handleValidSubmit)}>
        {formError && (
          <div
            role="alert"
            className="rounded-control border border-destructive bg-surface p-3 text-small text-destructive"
          >
            {formError}
          </div>
        )}

        <Input
          id="combo-name"
          label="Tên combo"
          required
          placeholder="VD: Combo Bắp Nước Đôi"
          error={form.formState.errors.name?.message}
          {...form.register('name')}
        />

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Input
            id="combo-price"
            label="Giá bán (VND)"
            required
            type="number"
            min={0}
            max={PG_INT32_MAX}
            step={1}
            className="tabular-nums"
            error={form.formState.errors.priceVnd?.message}
            {...form.register('priceVnd')}
          />
          <Select
            id="combo-status"
            label="Trạng thái"
            options={COMBO_STATUS_OPTIONS}
            error={form.formState.errors.status?.message}
            {...form.register('status')}
          />
        </div>

        <div className="space-y-1">
          <Textarea
            id="combo-desc"
            label="Mô tả"
            rows={3}
            maxLength={500}
            placeholder="Mô tả ngắn gọn về combo (tối đa 500 ký tự)"
            error={form.formState.errors.description?.message}
            {...form.register('description')}
          />
          <p className="text-right text-metadata tabular-nums text-muted-foreground">
            {descriptionValue.length}/500
          </p>
        </div>

        <div className="flex items-end gap-3">
          {showPreview ? (
            <img
              src={imageUrlValue.trim()}
              alt="Xem trước hình minh họa combo"
              width={48}
              height={48}
              className="h-12 w-12 shrink-0 rounded-control border border-border object-cover"
            />
          ) : null}
          <div className="min-w-0 flex-1">
            <Select
              id="combo-image-url"
              label="Hình minh họa"
              options={COMBO_IMAGE_OPTIONS}
              error={form.formState.errors.imageUrl?.message}
              {...form.register('imageUrl')}
            />
          </div>
        </div>

        <div className="space-y-3 border-t border-border pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-small font-bold text-foreground">Thành phần combo</span>
            <Button
              type="button"
              variant="outline"
              disabled={submitting}
              onClick={() => append({ itemName: '', quantity: '1' })}
            >
              + Thêm món
            </Button>
          </div>

          {itemsArrayError && (
            <p role="alert" className="text-small text-destructive">
              Lỗi: {itemsArrayError}
            </p>
          )}

          {fields.map((field, index) => (
            <div
              key={field.id}
              className="grid grid-cols-1 items-start gap-3 sm:grid-cols-[1fr_110px_auto]"
            >
              <Input
                label={`Tên món ${index + 1}`}
                required
                placeholder="VD: Nước ngọt 22oz"
                error={form.formState.errors.items?.[index]?.itemName?.message}
                {...form.register(`items.${index}.itemName`)}
              />
              <Input
                label={`Số lượng món ${index + 1}`}
                required
                type="number"
                min={1}
                max={PG_INT32_MAX}
                step={1}
                className="tabular-nums"
                error={form.formState.errors.items?.[index]?.quantity?.message}
                {...form.register(`items.${index}.quantity`)}
              />
              {fields.length > 1 && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={submitting}
                  className="sm:mt-6"
                  onClick={() => remove(index)}
                >
                  Xóa
                </Button>
              )}
            </div>
          ))}
        </div>

        <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-4">
          <Button type="button" variant="outline" disabled={submitting} onClick={handleClose}>
            Hủy
          </Button>
          <Button type="submit" loading={submitting}>
            {submitting
              ? isEdit
                ? 'Đang cập nhật…'
                : 'Đang tạo…'
              : isEdit
                ? 'Cập nhật combo'
                : 'Lưu combo'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
