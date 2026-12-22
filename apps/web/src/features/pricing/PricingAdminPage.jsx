import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { Button } from '../../components/ui/button.jsx';
import { formatVnd } from '../../lib/format.js';
import {
  createPricingRule,
  listPricingRules,
  pricingQueryKeys,
  quoteSeatPrices,
  updatePricingRule,
} from './pricing.api.js';

const createRuleSchema = z
  .object({
    name: z.string().trim().min(1, 'Tên quy tắc không được trống').max(200),
    scopeType: z.enum(['GLOBAL', 'CLUSTER', 'CINEMA']),
    scopeId: z.string().trim().optional(),
    seatTypeCode: z.enum(['NORMAL', 'VIP', 'COUPLE']),
    format: z.enum(['', '2D', '3D', 'IMAX']).optional(),
    priceVnd: z.coerce.number().int().min(0, 'Giá phải là số nguyên >= 0'),
    priority: z.coerce.number().int().default(0),
  })
  .superRefine((data, ctx) => {
    if (data.scopeType !== 'GLOBAL' && !z.string().uuid().safeParse(data.scopeId).success) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['scopeId'],
        message: 'Cần UUID hợp lệ cho CLUSTER / CINEMA',
      });
    }
  });

export function PricingAdminPage({ accessToken } = {}) {
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [actionError, setActionError] = useState('');
  const [quoteCinemaId, setQuoteCinemaId] = useState('');
  const [quoteFormat, setQuoteFormat] = useState('2D');

  const rulesQuery = useQuery({
    queryKey: pricingQueryKeys.rules({ page, pageSize: 50 }, accessToken),
    queryFn: () => listPricingRules({ page, pageSize: 50 }, accessToken),
  });

  const form = useForm({
    resolver: zodResolver(createRuleSchema),
    defaultValues: {
      name: '',
      scopeType: 'GLOBAL',
      scopeId: '',
      seatTypeCode: 'NORMAL',
      format: '',
      priceVnd: 85000,
      priority: 0,
    },
  });

  const scopeType = form.watch('scopeType');

  const createMutation = useMutation({
    mutationFn: (vals) =>
      createPricingRule(
        {
          name: vals.name,
          scopeType: vals.scopeType,
          scopeId: vals.scopeType === 'GLOBAL' ? null : vals.scopeId,
          seatTypeCode: vals.seatTypeCode,
          format: vals.format ? vals.format : null,
          priceVnd: vals.priceVnd,
          priority: vals.priority,
        },
        accessToken,
      ),
    onSuccess: () => {
      setActionError('');
      form.reset();
      queryClient.invalidateQueries({ queryKey: pricingQueryKeys.all });
    },
    onError: (err) => setActionError(err.message),
  });

  const toggleStatusMutation = useMutation({
    mutationFn: ({ id, status }) => updatePricingRule(id, { status }, accessToken),
    onSuccess: () => {
      setActionError('');
      queryClient.invalidateQueries({ queryKey: pricingQueryKeys.all });
    },
    onError: (err) => setActionError(err.message),
  });

  const quoteMutation = useMutation({
    mutationFn: () =>
      quoteSeatPrices({ cinemaId: quoteCinemaId, format: quoteFormat }, accessToken),
    onSuccess: () => setActionError(''),
    onError: (err) => setActionError(err.message),
  });

  const rules = rulesQuery.data?.data ?? [];
  const totalPages = rulesQuery.data?.meta?.totalPages ?? 1;

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-bold text-foreground">Quản lý Bảng giá vé</h1>
        <p className="text-sm text-muted">
          Quy tắc giá theo phạm vi (GLOBAL / CLUSTER / CINEMA), định dạng và loại ghế (VND).
        </p>
      </header>

      {actionError && (
        <div
          role="alert"
          className="rounded-lg border border-destructive bg-surface p-3 text-sm text-destructive"
        >
          {actionError}
        </div>
      )}

      <section className="rounded-xl border border-border bg-surface p-5">
        <h2 className="text-lg font-semibold">Tạo quy tắc giá mới</h2>
        <form
          className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
          onSubmit={form.handleSubmit((vals) => createMutation.mutate(vals))}
        >
          <div className="sm:col-span-2">
            <label htmlFor="rule-name" className="block text-xs font-medium text-muted">
              Tên quy tắc
            </label>
            <input
              id="rule-name"
              className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
              placeholder="VD: Giá 2D ghế thường toàn hệ thống"
              {...form.register('name')}
            />
            {form.formState.errors.name && (
              <p className="mt-1 text-xs text-destructive">{form.formState.errors.name.message}</p>
            )}
          </div>

          <div>
            <label htmlFor="rule-scope" className="block text-xs font-medium text-muted">
              Phạm vi
            </label>
            <select
              id="rule-scope"
              className="mt-1 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm"
              {...form.register('scopeType')}
            >
              <option value="GLOBAL">GLOBAL</option>
              <option value="CLUSTER">CLUSTER</option>
              <option value="CINEMA">CINEMA</option>
            </select>
          </div>

          {scopeType !== 'GLOBAL' && (
            <div>
              <label htmlFor="rule-scope-id" className="block text-xs font-medium text-muted">
                Scope ID (UUID)
              </label>
              <input
                id="rule-scope-id"
                className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
                {...form.register('scopeId')}
              />
              {form.formState.errors.scopeId && (
                <p className="mt-1 text-xs text-destructive">
                  {form.formState.errors.scopeId.message}
                </p>
              )}
            </div>
          )}

          <div>
            <label htmlFor="rule-seat-type" className="block text-xs font-medium text-muted">
              Loại ghế
            </label>
            <select
              id="rule-seat-type"
              className="mt-1 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm"
              {...form.register('seatTypeCode')}
            >
              <option value="NORMAL">NORMAL</option>
              <option value="VIP">VIP</option>
              <option value="COUPLE">COUPLE (giá cả cặp)</option>
            </select>
          </div>

          <div>
            <label htmlFor="rule-format" className="block text-xs font-medium text-muted">
              Định dạng
            </label>
            <select
              id="rule-format"
              className="mt-1 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm"
              {...form.register('format')}
            >
              <option value="">Tất cả định dạng</option>
              <option value="2D">2D</option>
              <option value="3D">3D</option>
              <option value="IMAX">IMAX</option>
            </select>
          </div>

          <div>
            <label htmlFor="rule-price" className="block text-xs font-medium text-muted">
              Giá (VND)
            </label>
            <input
              id="rule-price"
              type="number"
              min={0}
              className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
              {...form.register('priceVnd')}
            />
            {form.formState.errors.priceVnd && (
              <p className="mt-1 text-xs text-destructive">
                {form.formState.errors.priceVnd.message}
              </p>
            )}
          </div>

          <div>
            <label htmlFor="rule-priority" className="block text-xs font-medium text-muted">
              Độ ưu tiên
            </label>
            <input
              id="rule-priority"
              type="number"
              className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
              {...form.register('priority')}
            />
          </div>

          <div className="sm:col-span-2 lg:col-span-4">
            <Button type="submit" disabled={createMutation.isPending}>
              {createMutation.isPending ? 'Đang lưu…' : 'Tạo quy tắc giá'}
            </Button>
          </div>
        </form>
      </section>

      <section className="rounded-xl border border-border bg-surface p-5 space-y-4">
        <h2 className="text-lg font-semibold">Tra cứu nhanh giá server (/pricing/quote)</h2>
        <div className="flex flex-col gap-3 sm:flex-row">
          <input
            aria-label="Cinema ID để tra giá"
            className="flex-1 rounded-lg border border-border px-3 py-2 text-sm"
            placeholder="Nhập Cinema UUID…"
            value={quoteCinemaId}
            onChange={(e) => setQuoteCinemaId(e.target.value)}
          />
          <select
            aria-label="Định dạng chiếu để tra giá"
            className="rounded-lg border border-border bg-surface px-3 py-2 text-sm"
            value={quoteFormat}
            onChange={(e) => setQuoteFormat(e.target.value)}
          >
            <option value="2D">2D</option>
            <option value="3D">3D</option>
            <option value="IMAX">IMAX</option>
          </select>
          <Button
            type="button"
            disabled={!quoteCinemaId || quoteMutation.isPending}
            onClick={() => quoteMutation.mutate()}
          >
            Xem báo giá
          </Button>
        </div>

        {quoteMutation.data?.data && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {Object.entries(quoteMutation.data.data.pricesBySeatType).map(([type, entry]) => (
              <div key={type} className="rounded-lg border border-border bg-background p-3 text-sm">
                <p className="font-semibold">{type}</p>
                <p className="text-primary font-bold">
                  {entry.groupPriceVnd !== null
                    ? `${formatVnd(entry.groupPriceVnd)} / cặp`
                    : formatVnd(entry.priceVnd)}
                </p>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="rounded-xl border border-border bg-surface p-5 space-y-4">
        <h2 className="text-lg font-semibold">Danh sách quy tắc giá ({rules.length})</h2>
        {rulesQuery.isLoading ? (
          <LoadingState label="Đang tải bảng giá…" />
        ) : rulesQuery.isError ? (
          <ErrorState message={rulesQuery.error.message} onRetry={() => rulesQuery.refetch()} />
        ) : rules.length === 0 ? (
          <EmptyState title="Chưa có quy tắc giá" description="Hãy tạo quy tắc giá ở trên." />
        ) : (
          <ul className="divide-y divide-border">
            {rules.map((rule) => (
              <li
                key={rule.id}
                className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div>
                  <p className="font-semibold text-foreground">{rule.name}</p>
                  <p className="text-xs text-muted">
                    {rule.scopeType} · {rule.seatTypeCode} · {rule.format ?? 'Mọi định dạng'} · Ưu
                    tiên {rule.priority}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <span className="font-bold text-primary">{formatVnd(rule.priceVnd)}</span>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={toggleStatusMutation.isPending}
                    onClick={() =>
                      toggleStatusMutation.mutate({
                        id: rule.id,
                        status: rule.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE',
                      })
                    }
                  >
                    {rule.status === 'ACTIVE' ? 'Vô hiệu hóa' : 'Kích hoạt'}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {totalPages > 1 && (
          <nav
            aria-label="Phân trang quy tắc giá"
            className="flex items-center justify-between border-t border-border pt-3 text-xs text-muted"
          >
            <span>
              Trang {page} / {totalPages}
            </span>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                Trang trước
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              >
                Trang sau
              </Button>
            </div>
          </nav>
        )}
      </section>
    </div>
  );
}
