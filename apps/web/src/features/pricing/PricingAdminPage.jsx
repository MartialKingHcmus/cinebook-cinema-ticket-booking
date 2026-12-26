import { useState } from 'react';
import { useForm } from 'react-hook-form';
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
import {
  createPricingRule,
  listPricingRules,
  pricingQueryKeys,
  quoteSeatPrices,
  updatePricingRule,
} from './pricing.api.js';

const SCOPE_OPTIONS = [
  { value: 'GLOBAL', label: 'GLOBAL' },
  { value: 'CLUSTER', label: 'CLUSTER' },
  { value: 'CINEMA', label: 'CINEMA' },
];

const SEAT_TYPE_OPTIONS = [
  { value: 'NORMAL', label: 'NORMAL' },
  { value: 'VIP', label: 'VIP' },
  { value: 'COUPLE', label: 'COUPLE (giá cả cặp)' },
];

const RULE_FORMAT_OPTIONS = [
  { value: '', label: 'Tất cả định dạng' },
  { value: '2D', label: '2D' },
  { value: '3D', label: '3D' },
  { value: 'IMAX', label: 'IMAX' },
];

const QUOTE_FORMAT_OPTIONS = [
  { value: '2D', label: '2D' },
  { value: '3D', label: '3D' },
  { value: 'IMAX', label: 'IMAX' },
];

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

function statusBadgeClass(status) {
  return status === 'ACTIVE'
    ? 'border border-success-foreground bg-surface text-success-foreground'
    : 'border border-border bg-background text-muted-foreground';
}

export function PricingAdminPage({ accessToken } = {}) {
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [actionError, setActionError] = useState('');
  const [quoteCinemaId, setQuoteCinemaId] = useState('');
  const [quoteFormat, setQuoteFormat] = useState('2D');
  const [confirmTarget, setConfirmTarget] = useState(null);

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
      setConfirmTarget(null);
      queryClient.invalidateQueries({ queryKey: pricingQueryKeys.all });
    },
    onError: (err) => {
      setActionError(err.message);
      setConfirmTarget(null);
    },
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
        <h1 className="text-heading-md font-bold text-foreground">Quản lý Bảng giá vé</h1>
        <p className="text-small text-muted-foreground">
          Quy tắc giá theo phạm vi (GLOBAL / CLUSTER / CINEMA), định dạng và loại ghế (VND).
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
        <h2 className="text-heading-sm font-bold text-foreground">Tạo quy tắc giá mới</h2>
        <form
          noValidate
          className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4"
          onSubmit={form.handleSubmit((vals) => createMutation.mutate(vals))}
        >
          <div className="sm:col-span-2">
            <Input
              id="rule-name"
              label="Tên quy tắc"
              placeholder="VD: Giá 2D ghế thường toàn hệ thống"
              error={form.formState.errors.name?.message}
              {...form.register('name')}
            />
          </div>

          <Select
            id="rule-scope"
            label="Phạm vi"
            options={SCOPE_OPTIONS}
            error={form.formState.errors.scopeType?.message}
            {...form.register('scopeType')}
          />

          {scopeType !== 'GLOBAL' && (
            <Input
              id="rule-scope-id"
              label="Scope ID (UUID)"
              error={form.formState.errors.scopeId?.message}
              {...form.register('scopeId')}
            />
          )}

          <Select
            id="rule-seat-type"
            label="Loại ghế"
            options={SEAT_TYPE_OPTIONS}
            error={form.formState.errors.seatTypeCode?.message}
            {...form.register('seatTypeCode')}
          />

          <Select
            id="rule-format"
            label="Định dạng"
            options={RULE_FORMAT_OPTIONS}
            error={form.formState.errors.format?.message}
            {...form.register('format')}
          />

          <Input
            id="rule-price"
            label="Giá (VND)"
            type="number"
            min={0}
            error={form.formState.errors.priceVnd?.message}
            {...form.register('priceVnd')}
          />

          <Input
            id="rule-priority"
            label="Độ ưu tiên"
            type="number"
            error={form.formState.errors.priority?.message}
            {...form.register('priority')}
          />

          <div className="sm:col-span-2 lg:col-span-4">
            <Button type="submit" loading={createMutation.isPending}>
              {createMutation.isPending ? 'Đang lưu…' : 'Tạo quy tắc giá'}
            </Button>
          </div>
        </form>
      </Card>

      <Card className="min-w-0 space-y-4 p-5">
        <h2 className="text-heading-sm font-bold text-foreground">
          Tra cứu nhanh giá server (/pricing/quote)
        </h2>
        <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[1fr_180px_auto]">
          <Input
            id="quote-cinema-id"
            label="Cinema ID để tra giá"
            placeholder="Nhập Cinema UUID…"
            value={quoteCinemaId}
            onChange={(e) => setQuoteCinemaId(e.target.value)}
          />
          <Select
            id="quote-format"
            label="Định dạng chiếu để tra giá"
            value={quoteFormat}
            options={QUOTE_FORMAT_OPTIONS}
            onChange={(e) => setQuoteFormat(e.target.value)}
          />
          <Button
            type="button"
            loading={quoteMutation.isPending}
            disabled={!quoteCinemaId}
            onClick={() => quoteMutation.mutate()}
          >
            Xem báo giá
          </Button>
        </div>

        {quoteMutation.data?.data && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {Object.entries(quoteMutation.data.data.pricesBySeatType).map(([type, entry]) => (
              <div
                key={type}
                className="rounded-control border border-border bg-background p-3 text-small"
              >
                <p className="font-semibold text-foreground">{type}</p>
                <p className="font-bold tabular-nums text-primary">
                  {entry.groupPriceVnd !== null
                    ? `${formatVnd(entry.groupPriceVnd)} / cặp`
                    : formatVnd(entry.priceVnd)}
                </p>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card className="min-w-0 space-y-4 p-5">
        <h2 className="text-heading-sm font-bold text-foreground">
          Danh sách quy tắc giá (<span className="tabular-nums">{rules.length}</span>)
        </h2>
        {rulesQuery.isLoading ? (
          <LoadingState label="Đang tải bảng giá…" />
        ) : rulesQuery.isError ? (
          <ErrorState message={rulesQuery.error.message} onRetry={() => rulesQuery.refetch()} />
        ) : rules.length === 0 ? (
          <EmptyState title="Chưa có quy tắc giá" description="Hãy tạo quy tắc giá ở trên." />
        ) : (
          <Table label="Danh sách quy tắc giá" className="min-w-[42rem]">
            <TableCaption>Danh sách quy tắc giá vé có thể cuộn ngang theo vùng.</TableCaption>
            <TableHeader>
              <TableRow>
                <TableHead>Quy tắc</TableHead>
                <TableHead>Phạm vi &amp; loại ghế</TableHead>
                <TableHead>Ưu tiên</TableHead>
                <TableHead>Giá (VND)</TableHead>
                <TableHead>Trạng thái</TableHead>
                <TableHead>Thao tác</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rules.map((rule) => {
                const nextStatus = rule.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE';
                return (
                  <TableRow key={rule.id}>
                    <TableCell className="font-semibold text-foreground">{rule.name}</TableCell>
                    <TableCell className="text-small text-muted-foreground">
                      {rule.scopeType} · {rule.seatTypeCode} · {rule.format ?? 'Mọi định dạng'}
                    </TableCell>
                    <TableCell className="text-small tabular-nums text-foreground">
                      {rule.priority}
                    </TableCell>
                    <TableCell className="font-bold tabular-nums text-primary">
                      {formatVnd(rule.priceVnd)}
                    </TableCell>
                    <TableCell>
                      <Badge className={statusBadgeClass(rule.status)}>{rule.status}</Badge>
                    </TableCell>
                    <TableCell>
                      <Button
                        type="button"
                        variant={rule.status === 'ACTIVE' ? 'outline' : 'secondary'}
                        disabled={toggleStatusMutation.isPending}
                        onClick={() =>
                          setConfirmTarget({
                            id: rule.id,
                            name: rule.name,
                            nextStatus,
                          })
                        }
                      >
                        {rule.status === 'ACTIVE' ? 'Vô hiệu hóa' : 'Kích hoạt'}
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
            label="Phân trang quy tắc giá"
            page={page}
            totalPages={totalPages}
            onPageChange={setPage}
            disabled={rulesQuery.isFetching}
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
            ? 'Xác nhận vô hiệu hóa quy tắc giá'
            : 'Xác nhận kích hoạt quy tắc giá'
        }
        description={
          confirmTarget
            ? `Chuyển quy tắc "${confirmTarget.name}" sang trạng thái ${confirmTarget.nextStatus}?`
            : ''
        }
        confirmLabel={confirmTarget?.nextStatus === 'INACTIVE' ? 'Vô hiệu hóa' : 'Kích hoạt'}
      />
    </div>
  );
}
