import { useState } from 'react';
import { useFieldArray, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { Button } from '../../components/ui/button.jsx';
import { formatVnd } from '../../lib/format.js';
import { comboQueryKeys, createCombo, listCombos, updateCombo } from './combos.api.js';

const createComboSchema = z
  .object({
    name: z.string().trim().min(1, 'Tên combo không được trống').max(200),
    description: z.string().trim().max(500).optional(),
    priceVnd: z.coerce.number().int().min(0, 'Giá combo phải >= 0'),
    items: z
      .array(
        z.object({
          itemName: z.string().trim().min(1, 'Tên món không được trống').max(150),
          quantity: z.coerce.number().int().min(1, 'Số lượng >= 1'),
        }),
      )
      .min(1, 'Combo phải có ít nhất 1 món'),
  })
  .superRefine((data, ctx) => {
    const seen = new Set();
    data.items.forEach((item, idx) => {
      const key = item.itemName.trim().toLowerCase();
      if (seen.has(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['items', idx, 'itemName'],
          message: 'Tên món bị trùng trong cùng combo',
        });
      }
      seen.add(key);
    });
  });

export function CombosAdminPage({ accessToken } = {}) {
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState('');
  const [actionError, setActionError] = useState('');

  const combosQuery = useQuery({
    queryKey: comboQueryKeys.list(
      { page, pageSize: 50, status: statusFilter || undefined },
      accessToken,
    ),
    queryFn: () =>
      listCombos({ page, pageSize: 50, status: statusFilter || undefined }, accessToken),
  });

  const form = useForm({
    resolver: zodResolver(createComboSchema),
    defaultValues: {
      name: '',
      description: '',
      priceVnd: 65000,
      items: [{ itemName: 'Bắp rang bơ lớn', quantity: 1 }],
    },
  });

  const { fields, append, remove } = useFieldArray({
    control: form.control,
    name: 'items',
  });

  const createMutation = useMutation({
    mutationFn: (vals) =>
      createCombo(
        {
          name: vals.name,
          description: vals.description || null,
          priceVnd: vals.priceVnd,
          items: vals.items,
        },
        accessToken,
      ),
    onSuccess: () => {
      setActionError('');
      form.reset({
        name: '',
        description: '',
        priceVnd: 65000,
        items: [{ itemName: 'Bắp rang bơ lớn', quantity: 1 }],
      });
      queryClient.invalidateQueries({ queryKey: comboQueryKeys.all });
    },
    onError: (err) => setActionError(err.message),
  });

  const toggleStatusMutation = useMutation({
    mutationFn: ({ id, status }) => updateCombo(id, { status }, accessToken),
    onSuccess: () => {
      setActionError('');
      queryClient.invalidateQueries({ queryKey: comboQueryKeys.all });
    },
    onError: (err) => setActionError(err.message),
  });

  const combos = combosQuery.data?.data ?? [];
  const totalPages = combosQuery.data?.meta?.totalPages ?? 1;

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-bold text-foreground">Quản lý Combo bắp nước</h1>
        <p className="text-sm text-muted">
          Tạo mới, quản lý danh sách thành phần và bật/tắt trạng thái bán combo.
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
        <h2 className="text-lg font-semibold">Tạo combo mới</h2>
        <form
          className="mt-4 space-y-4"
          onSubmit={form.handleSubmit((vals) => createMutation.mutate(vals))}
        >
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="combo-name" className="block text-xs font-medium text-muted">
                Tên combo
              </label>
              <input
                id="combo-name"
                className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
                placeholder="VD: Combo Bắp Nước 1"
                {...form.register('name')}
              />
              {form.formState.errors.name && (
                <p className="mt-1 text-xs text-destructive">
                  {form.formState.errors.name.message}
                </p>
              )}
            </div>
            <div>
              <label htmlFor="combo-price" className="block text-xs font-medium text-muted">
                Giá (VND)
              </label>
              <input
                id="combo-price"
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
              <label htmlFor="combo-desc" className="block text-xs font-medium text-muted">
                Mô tả
              </label>
              <input
                id="combo-desc"
                className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
                {...form.register('description')}
              />
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-muted">Thành phần combo</span>
              <Button
                type="button"
                variant="outline"
                onClick={() => append({ itemName: '', quantity: 1 })}
              >
                + Thêm món
              </Button>
            </div>
            {fields.map((field, index) => (
              <div key={field.id} className="flex flex-col gap-2 sm:flex-row sm:items-start">
                <div className="flex-1">
                  <input
                    aria-label={`Tên món ${index + 1}`}
                    className="w-full rounded-lg border border-border px-3 py-2 text-sm"
                    placeholder="Tên món (VD: Nước ngọt 22oz)"
                    {...form.register(`items.${index}.itemName`)}
                  />
                  {form.formState.errors.items?.[index]?.itemName && (
                    <p className="mt-1 text-xs text-destructive">
                      {form.formState.errors.items[index].itemName.message}
                    </p>
                  )}
                </div>
                <input
                  aria-label={`Số lượng món ${index + 1}`}
                  type="number"
                  min={1}
                  className="w-24 rounded-lg border border-border px-3 py-2 text-sm"
                  {...form.register(`items.${index}.quantity`)}
                />
                {fields.length > 1 && (
                  <Button type="button" variant="outline" onClick={() => remove(index)}>
                    Xóa
                  </Button>
                )}
              </div>
            ))}
          </div>

          <Button type="submit" disabled={createMutation.isPending}>
            {createMutation.isPending ? 'Đang tạo…' : 'Lưu combo'}
          </Button>
        </form>
      </section>

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">Danh sách combo ({combos.length})</h2>
          <select
            aria-label="Lọc combo theo trạng thái"
            className="rounded-lg border border-border bg-surface px-3 py-1.5 text-sm"
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setPage(1);
            }}
          >
            <option value="">Tất cả trạng thái</option>
            <option value="ACTIVE">ACTIVE</option>
            <option value="INACTIVE">INACTIVE</option>
          </select>
        </div>
        {combosQuery.isLoading ? (
          <LoadingState label="Đang tải combo…" />
        ) : combosQuery.isError ? (
          <ErrorState message={combosQuery.error.message} onRetry={() => combosQuery.refetch()} />
        ) : combos.length === 0 ? (
          <EmptyState title="Chưa có combo" description="Hãy tạo combo đầu tiên ở trên." />
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {combos.map((combo) => (
              <article
                key={combo.id}
                className="flex flex-col justify-between gap-3 rounded-xl border border-border bg-surface p-4"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="font-semibold text-foreground">{combo.name}</h3>
                    <span className="font-bold text-primary">{formatVnd(combo.priceVnd)}</span>
                  </div>
                  {combo.description && (
                    <p className="mt-1 text-xs text-muted">{combo.description}</p>
                  )}
                  <ul className="mt-2 list-disc pl-5 text-xs text-foreground">
                    {(combo.items ?? []).map((item) => (
                      <li key={item.id ?? item.itemName}>
                        {item.quantity} × {item.itemName}
                      </li>
                    ))}
                  </ul>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-muted">{combo.status}</span>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={toggleStatusMutation.isPending}
                    onClick={() =>
                      toggleStatusMutation.mutate({
                        id: combo.id,
                        status: combo.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE',
                      })
                    }
                  >
                    {combo.status === 'ACTIVE' ? 'Ngừng bán' : 'Mở bán'}
                  </Button>
                </div>
              </article>
            ))}
          </div>
        )}
        {totalPages > 1 && (
          <nav
            aria-label="Phân trang combo"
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
