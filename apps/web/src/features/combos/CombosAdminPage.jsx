import { useState } from 'react';
import { useFieldArray, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { Button } from '../../components/ui/button.jsx';
import { ConfirmDialog } from '../../components/ui/confirm-dialog.jsx';
import { Badge, Card } from '../../components/ui/feedback.jsx';
import { Input, Select } from '../../components/ui/fields.jsx';
import { Pagination } from '../../components/ui/pagination.jsx';
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table.jsx';
import { formatVnd } from '../../lib/format.js';
import { comboQueryKeys, createCombo, listAdminCombos, updateCombo } from './combos.api.js';

const STATUS_FILTER_OPTIONS = [
  { value: '', label: 'Tất cả trạng thái' },
  { value: 'ACTIVE', label: 'ACTIVE' },
  { value: 'INACTIVE', label: 'INACTIVE' },
];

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

function statusBadgeClass(status) {
  return status === 'ACTIVE'
    ? 'border border-success-foreground bg-surface text-success-foreground'
    : 'border border-border bg-background text-muted-foreground';
}

export function CombosAdminPage({ accessToken } = {}) {
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState('');
  const [actionError, setActionError] = useState('');
  const [confirmTarget, setConfirmTarget] = useState(null);

  const combosQuery = useQuery({
    queryKey: comboQueryKeys.adminList(
      { page, pageSize: 50, status: statusFilter || undefined },
      accessToken,
    ),
    queryFn: ({ signal }) =>
      listAdminCombos({ page, pageSize: 50, status: statusFilter || undefined }, accessToken, {
        signal,
      }),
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
      setConfirmTarget(null);
      queryClient.invalidateQueries({ queryKey: comboQueryKeys.all });
    },
    onError: (err) => {
      setActionError(err.message);
      setConfirmTarget(null);
    },
  });

  const combos = combosQuery.data?.data ?? [];
  const totalPages = combosQuery.data?.meta?.totalPages ?? 1;

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-heading-md font-bold text-foreground">Quản lý Combo bắp nước</h1>
        <p className="text-small text-muted-foreground">
          Tạo mới, quản lý danh sách thành phần và bật/tắt trạng thái bán combo.
        </p>
      </header>

      {actionError && (
        <div
          role="alert"
          className="rounded-control border border-destructive bg-surface p-3 text-small text-destructive"
        >
          {actionError}
        </div>
      )}

      <Card className="min-w-0 space-y-4 p-5">
        <h2 className="text-heading-sm font-bold text-foreground">Tạo combo mới</h2>
        <form
          noValidate
          className="space-y-4"
          onSubmit={form.handleSubmit((vals) => createMutation.mutate(vals))}
        >
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Input
              id="combo-name"
              label="Tên combo"
              placeholder="VD: Combo Bắp Nước 1"
              error={form.formState.errors.name?.message}
              {...form.register('name')}
            />
            <Input
              id="combo-price"
              label="Giá (VND)"
              type="number"
              min={0}
              error={form.formState.errors.priceVnd?.message}
              {...form.register('priceVnd')}
            />
            <Input
              id="combo-desc"
              label="Mô tả"
              error={form.formState.errors.description?.message}
              {...form.register('description')}
            />
          </div>

          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-small font-bold text-foreground">Thành phần combo</span>
              <Button
                type="button"
                variant="outline"
                onClick={() => append({ itemName: '', quantity: 1 })}
              >
                + Thêm món
              </Button>
            </div>
            {fields.map((field, index) => (
              <div
                key={field.id}
                className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[1fr_120px_auto]"
              >
                <Input
                  label={`Tên món ${index + 1}`}
                  placeholder="Tên món (VD: Nước ngọt 22oz)"
                  error={form.formState.errors.items?.[index]?.itemName?.message}
                  {...form.register(`items.${index}.itemName`)}
                />
                <Input
                  label={`Số lượng món ${index + 1}`}
                  type="number"
                  min={1}
                  error={form.formState.errors.items?.[index]?.quantity?.message}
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

          <Button type="submit" loading={createMutation.isPending}>
            {createMutation.isPending ? 'Đang tạo…' : 'Lưu combo'}
          </Button>
        </form>
      </Card>

      <Card className="min-w-0 space-y-4 p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <h2 className="text-heading-sm font-bold text-foreground">
            Danh sách combo (<span className="tabular-nums">{combos.length}</span>)
          </h2>
          <Select
            label="Lọc combo theo trạng thái"
            value={statusFilter}
            options={STATUS_FILTER_OPTIONS}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setPage(1);
            }}
          />
        </div>

        {combosQuery.isLoading ? (
          <LoadingState label="Đang tải combo…" />
        ) : combosQuery.isError ? (
          <ErrorState message={combosQuery.error.message} onRetry={() => combosQuery.refetch()} />
        ) : combos.length === 0 ? (
          <EmptyState title="Chưa có combo" description="Hãy tạo combo đầu tiên ở trên." />
        ) : (
          <Table label="Danh sách combo" className="min-w-[42rem]">
            <TableCaption>Danh sách combo bắp nước có thể cuộn ngang theo vùng.</TableCaption>
            <TableHeader>
              <TableRow>
                <TableHead>Combo</TableHead>
                <TableHead>Thành phần</TableHead>
                <TableHead>Giá (VND)</TableHead>
                <TableHead>Trạng thái</TableHead>
                <TableHead>Thao tác</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {combos.map((combo) => {
                const nextStatus = combo.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE';
                return (
                  <TableRow key={combo.id}>
                    <TableCell>
                      <div className="flex items-center gap-3">
                        {combo.imageUrl &&
                          (combo.imageUrl.startsWith('/') ||
                            combo.imageUrl.startsWith('https://') ||
                            combo.imageUrl.startsWith('http://')) && (
                            <img
                              src={combo.imageUrl}
                              alt={combo.name}
                              loading="lazy"
                              width={44}
                              height={44}
                              className="h-11 w-11 shrink-0 rounded-control border border-border object-cover"
                            />
                          )}
                        <div className="min-w-0">
                          <p className="font-semibold text-foreground">{combo.name}</p>
                          {combo.description && (
                            <p className="text-metadata text-muted-foreground">
                              {combo.description}
                            </p>
                          )}
                        </div>
                      </div>
                    </TableCell>
                    <TableCell>
                      <ul className="list-disc space-y-0.5 pl-4 text-small text-foreground">
                        {(combo.items ?? []).map((item) => (
                          <li key={item.id ?? item.itemName} className="tabular-nums">
                            {item.quantity} × {item.itemName}
                          </li>
                        ))}
                      </ul>
                    </TableCell>
                    <TableCell className="font-bold tabular-nums text-primary">
                      {formatVnd(combo.priceVnd)}
                    </TableCell>
                    <TableCell>
                      <Badge className={statusBadgeClass(combo.status)}>{combo.status}</Badge>
                    </TableCell>
                    <TableCell>
                      <Button
                        type="button"
                        variant={combo.status === 'ACTIVE' ? 'outline' : 'secondary'}
                        disabled={toggleStatusMutation.isPending}
                        onClick={() =>
                          setConfirmTarget({
                            id: combo.id,
                            name: combo.name,
                            nextStatus,
                          })
                        }
                      >
                        {combo.status === 'ACTIVE' ? 'Ngừng bán' : 'Mở bán'}
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
        {totalPages > 1 && (
          <Pagination
            label="Phân trang combo"
            page={page}
            totalPages={totalPages}
            onPageChange={setPage}
            disabled={combosQuery.isFetching}
          />
        )}
      </Card>

      <ConfirmDialog
        open={Boolean(confirmTarget)}
        onClose={() => {
          if (!toggleStatusMutation.isPending) setConfirmTarget(null);
        }}
        onConfirm={() => {
          if (!confirmTarget || toggleStatusMutation.isPending) return;
          toggleStatusMutation.mutate({
            id: confirmTarget.id,
            status: confirmTarget.nextStatus,
          });
        }}
        loading={toggleStatusMutation.isPending}
        variant={confirmTarget?.nextStatus === 'INACTIVE' ? 'destructive' : 'primary'}
        title={
          confirmTarget?.nextStatus === 'INACTIVE'
            ? 'Xác nhận ngừng bán combo'
            : 'Xác nhận mở bán combo'
        }
        description={
          confirmTarget
            ? `Chuyển combo "${confirmTarget.name}" sang trạng thái ${confirmTarget.nextStatus}?`
            : ''
        }
        confirmLabel={confirmTarget?.nextStatus === 'INACTIVE' ? 'Ngừng bán' : 'Mở bán'}
      />
    </div>
  );
}
