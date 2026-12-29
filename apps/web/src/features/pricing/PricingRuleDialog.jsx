import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Controller, useForm } from 'react-hook-form';
import { z } from 'zod';
import { Button } from '../../components/ui/button.jsx';
import { Input, Select } from '../../components/ui/fields.jsx';
import { Dialog } from '../../components/ui/overlay.jsx';
import { createPricingRule, pricingQueryKeys, updatePricingRule } from './pricing.api.js';
import {
  anyFormat,
  formatOptions,
  pricingDatePayload,
  scopeName,
  scopeOptions,
  seatOptions,
  SEAT_LABELS,
  toVietnamDateInput,
} from './pricing-presentation.js';

const localDate = z
  .string()
  .refine(
    (value) =>
      value === '' ||
      (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value) &&
        Number.isFinite(Date.parse(value + '+07:00'))),
    'Nhập ngày và giờ hợp lệ.',
  );

function ruleSchema(rule) {
  return z
    .object({
      name: z.string().trim().min(1, 'Nhập tên quy tắc.').max(200, 'Tối đa 200 ký tự.'),
      scopeType: z.enum(['GLOBAL', 'CLUSTER', 'CINEMA']),
      scopeId: z.string(),
      seatTypeCode: z.enum(['NORMAL', 'VIP', 'COUPLE']),
      format: z.enum(['', '2D', '3D', 'IMAX']),
      priceVnd: z.preprocess(
        (value) => (value === '' ? Number.NaN : Number(value)),
        z
          .number({ error: 'Nhập giá vé.' })
          .int('Nhập giá nguyên bằng đồng.')
          .min(0)
          .max(2147483647),
      ),
      priority: z.coerce.number().int('Nhập số nguyên.').min(-2147483648).max(2147483647),
      validFrom: localDate,
      validTo: localDate,
    })
    .superRefine((values, ctx) => {
      if (values.scopeType !== 'GLOBAL' && !z.uuid().safeParse(values.scopeId).success) {
        ctx.addIssue({
          code: 'custom',
          path: ['scopeId'],
          message: 'Chọn rạp hoặc cụm rạp áp dụng.',
        });
      }
      if (
        !localDate.safeParse(values.validFrom).success ||
        !localDate.safeParse(values.validTo).success
      ) {
        return;
      }
      const from = pricingDatePayload(values.validFrom, rule?.validFrom);
      const to = pricingDatePayload(values.validTo, rule?.validTo);
      if (from && to && Date.parse(to) <= Date.parse(from)) {
        ctx.addIssue({
          code: 'custom',
          path: ['validTo'],
          message: 'Thời điểm kết thúc phải sau thời điểm bắt đầu.',
        });
      }
    });
}

export function PricingRuleDialog({ accessToken, rule, catalog, onClose, onSave }) {
  const queryClient = useQueryClient();
  const form = useForm({
    resolver: zodResolver(ruleSchema(rule)),
    defaultValues: {
      name: rule?.name ?? '',
      scopeType: rule?.scopeType ?? 'GLOBAL',
      scopeId: rule?.scopeId ?? '',
      seatTypeCode: rule?.seatTypeCode ?? 'NORMAL',
      format: rule?.format ?? '',
      priceVnd: rule?.priceVnd ?? '',
      priority: rule?.priority ?? 0,
      validFrom: toVietnamDateInput(rule?.validFrom),
      validTo: toVietnamDateInput(rule?.validTo),
    },
  });
  const {
    control,
    register,
    handleSubmit,
    formState: { errors },
  } = form;
  const scopeType = form.watch('scopeType');
  const seatType = form.watch('seatTypeCode');
  const items = scopeType === 'CINEMA' ? catalog.cinemas : catalog.clusters;
  const targetLabel = scopeType === 'CINEMA' ? 'Rạp áp dụng' : 'Cụm rạp áp dụng';

  const mutation = useMutation({
    mutationFn(values) {
      const body = {
        name: values.name,
        priceVnd: values.priceVnd,
        priority: values.priority,
        validFrom: pricingDatePayload(values.validFrom, rule?.validFrom),
        validTo: pricingDatePayload(values.validTo, rule?.validTo),
      };
      if (rule) return updatePricingRule(rule.id, body, accessToken);
      return createPricingRule(
        {
          ...body,
          scopeType: values.scopeType,
          scopeId: values.scopeType === 'GLOBAL' ? null : values.scopeId,
          seatTypeCode: values.seatTypeCode,
          format: values.format || null,
        },
        accessToken,
      );
    },
    onSuccess() {
      queryClient.invalidateQueries({ queryKey: pricingQueryKeys.all });
      onSave(rule ? 'Đã cập nhật quy tắc giá.' : 'Đã thêm quy tắc giá.');
    },
  });

  function close() {
    if (!mutation.isPending) onClose();
  }

  return (
    <Dialog
      open
      wide
      onClose={close}
      busy={mutation.isPending}
      title={rule ? 'Sửa quy tắc giá' : 'Thêm quy tắc giá'}
    >
      <form
        noValidate
        className="space-y-5"
        onSubmit={handleSubmit((values) => mutation.mutate(values))}
      >
        <fieldset className="grid gap-4 sm:grid-cols-2" disabled={mutation.isPending}>
          <div className="sm:col-span-2">
            <Input
              label="Tên quy tắc"
              placeholder="Giá 2D ghế thường Nguyễn Trãi"
              error={errors.name?.message}
              {...register('name')}
            />
          </div>
          {rule ? (
            <p className="rounded-control bg-background px-4 py-3 text-small text-muted-foreground sm:col-span-2">
              {scopeName(rule, catalog.cinemas, catalog.clusters)} ·{' '}
              {SEAT_LABELS[rule.seatTypeCode]} · {rule.format ?? anyFormat.label}
            </p>
          ) : (
            <>
              <Controller
                control={control}
                name="scopeType"
                render={({ field }) => (
                  <Select
                    {...field}
                    label="Phạm vi"
                    options={scopeOptions}
                    onChange={(event) => {
                      field.onChange(event);
                      form.resetField('scopeId');
                    }}
                  />
                )}
              />
              {scopeType !== 'GLOBAL' && (
                <div className="space-y-2">
                  <Controller
                    control={control}
                    name="scopeId"
                    render={({ field }) => (
                      <Select
                        {...field}
                        label={targetLabel}
                        disabled={catalog.pending || catalog.failed || items.length === 0}
                        error={errors.scopeId?.message}
                        options={[
                          {
                            value: '',
                            label: catalog.pending
                              ? 'Đang tải…'
                              : 'Chọn ' + targetLabel.toLowerCase(),
                          },
                          ...items.map(({ id, name }) => ({ value: id, label: name })),
                        ]}
                      />
                    )}
                  />
                  {catalog.failed && (
                    <Button type="button" variant="ghost" onClick={catalog.retry}>
                      Tải lại danh sách
                    </Button>
                  )}
                  {!catalog.pending && !catalog.failed && items.length === 0 && (
                    <p className="text-small text-muted-foreground">
                      Chưa có rạp hoặc cụm rạp để chọn.
                    </p>
                  )}
                </div>
              )}
              <Controller
                control={control}
                name="seatTypeCode"
                render={({ field }) => <Select {...field} label="Loại ghế" options={seatOptions} />}
              />
              <Controller
                control={control}
                name="format"
                render={({ field }) => (
                  <Select {...field} label="Định dạng" options={[anyFormat, ...formatOptions]} />
                )}
              />
            </>
          )}
          <Input
            label={seatType === 'COUPLE' ? 'Giá cả cặp (VND)' : 'Giá mỗi ghế (VND)'}
            type="number"
            min={0}
            max={2147483647}
            step={1}
            error={errors.priceVnd?.message}
            {...register('priceVnd')}
          />
        </fieldset>
        <fieldset className="space-y-3 border-t border-border pt-4" disabled={mutation.isPending}>
          <legend className="pe-3 font-semibold">Thời gian hiệu lực</legend>
          <p className="text-small text-muted-foreground">
            Giờ Việt Nam (UTC+7). Bỏ trống mốc nào để không giới hạn mốc đó.
          </p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              label="Bắt đầu"
              type="datetime-local"
              error={errors.validFrom?.message}
              {...register('validFrom')}
            />
            <Input
              label="Kết thúc"
              type="datetime-local"
              error={errors.validTo?.message}
              {...register('validTo')}
            />
          </div>
        </fieldset>
        <details
          open={Boolean(errors.priority) || undefined}
          className="rounded-control border border-border bg-background p-3"
        >
          <summary className="cursor-pointer font-semibold">Nâng cao</summary>
          <div className="mt-3 max-w-sm">
            <Input
              label="Độ ưu tiên"
              type="number"
              step={1}
              disabled={mutation.isPending}
              error={errors.priority?.message}
              description="Hệ thống xét phạm vi và định dạng trước. Nếu ngang nhau, số lớn hơn được chọn."
              {...register('priority')}
            />
          </div>
        </details>
        {mutation.isError && (
          <p role="alert" className="text-small text-destructive">
            {mutation.error.message}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-4">
          <Button type="button" variant="outline" disabled={mutation.isPending} onClick={close}>
            Hủy
          </Button>
          <Button type="submit" loading={mutation.isPending}>
            {rule ? 'Lưu thay đổi' : 'Thêm quy tắc'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
