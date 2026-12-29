import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { RowActions } from '../../components/ui/row-actions.jsx';
import { Button } from '../../components/ui/button.jsx';
import { ConfirmDialog } from '../../components/ui/confirm-dialog.jsx';
import { Badge, Card, Toast } from '../../components/ui/feedback.jsx';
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
import { ComboFormDrawer } from './ComboFormDrawer.jsx';
import {
  COMBO_FILTER_STATUS_OPTIONS,
  COMBO_SORT_OPTIONS,
  COMBO_STATUS_LABELS,
  DEFAULT_ORDER,
  DEFAULT_PAGE_SIZE,
  DEFAULT_SORT,
  buildComboSearchParams,
  parseComboSearchParams,
} from './combo-form.schema.js';
import {
  comboQueryKeys,
  createCombo,
  isSafeComboImageUrl,
  listAdminCombos,
  updateCombo,
} from './combos.api.js';

function statusBadgeClass(status) {
  return status === 'ACTIVE'
    ? 'border border-success-foreground/45 bg-success-foreground/10 text-success-foreground'
    : 'border border-border bg-background text-muted-foreground';
}

export function CombosAdminPage({ accessToken } = {}) {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const filters = parseComboSearchParams(searchParams);

  const [searchDraft, setSearchDraft] = useState(filters.q);
  const [drawerState, setDrawerState] = useState({ open: false, mode: 'create', combo: null });
  const [confirmTarget, setConfirmTarget] = useState(null);
  const [actionError, setActionError] = useState('');
  const [toastMessage, setToastMessage] = useState('');

  const createButtonRef = useRef(null);
  const errorBannerRef = useRef(null);
  const toastTimerRef = useRef(null);

  useEffect(() => {
    setSearchDraft(filters.q);
  }, [filters.q]);

  useEffect(() => {
    if (searchDraft.trim() === filters.q.trim()) return undefined;
    const timer = window.setTimeout(() => {
      setSearchParams(buildComboSearchParams({ ...filters, q: searchDraft, page: 1 }), {
        replace: true,
      });
    }, 300);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchDraft]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (actionError) errorBannerRef.current?.focus();
  }, [actionError]);

  function showToast(message) {
    setToastMessage(message);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMessage(''), 4000);
  }

  function updateFilters(patch) {
    setSearchParams(buildComboSearchParams({ ...filters, ...patch }), { replace: true });
  }

  function clearAllFilters() {
    setSearchDraft('');
    setSearchParams(new URLSearchParams(), { replace: true });
  }

  const queryParams = {
    page: filters.page,
    pageSize: DEFAULT_PAGE_SIZE,
    sort: filters.sort,
    order: filters.order,
    status: filters.status || undefined,
    q: filters.q.trim() || undefined,
  };

  const combosQuery = useQuery({
    queryKey: comboQueryKeys.adminList(queryParams, accessToken),
    queryFn: ({ signal }) => listAdminCombos(queryParams, accessToken, { signal }),
  });

  const createMutation = useMutation({
    mutationFn: (payload) => createCombo(payload, accessToken),
    onSuccess: (res) => {
      setActionError('');
      setDrawerState({ open: false, mode: 'create', combo: null });
      const createdName = res?.data?.name;
      showToast(createdName ? `Đã tạo combo "${createdName}".` : 'Đã tạo combo mới.');
      queryClient.invalidateQueries({ queryKey: comboQueryKeys.all });
    },
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, payload }) => updateCombo(id, payload, accessToken),
    onSuccess: (res) => {
      setActionError('');
      setDrawerState({ open: false, mode: 'create', combo: null });
      const updatedName = res?.data?.name;
      showToast(updatedName ? `Đã cập nhật combo "${updatedName}".` : 'Đã cập nhật combo.');
      queryClient.invalidateQueries({ queryKey: comboQueryKeys.all });
    },
  });

  const toggleStatusMutation = useMutation({
    mutationFn: ({ id, status }) => updateCombo(id, { status }, accessToken),
    onSuccess: (_res, vars) => {
      setActionError('');
      setConfirmTarget(null);
      const label = COMBO_STATUS_LABELS[vars.status] ?? vars.status;
      showToast(`Đã chuyển combo sang trạng thái ${label}.`);
      queryClient.invalidateQueries({ queryKey: comboQueryKeys.all });
    },
    onError: (err) => {
      setConfirmTarget(null);
      setActionError(err?.message || 'Không thể cập nhật trạng thái combo. Vui lòng thử lại.');
    },
  });

  const combos = combosQuery.data?.data ?? [];
  const totalItems = combosQuery.data?.meta?.totalItems ?? combos.length;
  const totalPages = combosQuery.data?.meta?.totalPages ?? 1;
  const hasActiveFilters = Boolean(
    filters.q.trim() ||
    filters.status ||
    filters.sort !== DEFAULT_SORT ||
    filters.order !== DEFAULT_ORDER,
  );
  const sortValue = `${filters.sort}:${filters.order}`;
  const isDrawerSubmitting = createMutation.isPending || updateMutation.isPending;

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-heading-md font-bold text-foreground">Quản lý Combo bắp nước</h1>
          <p className="text-small text-muted-foreground">
            Quản lý giá bán, thành phần, hình minh họa và trạng thái mở bán tại rạp.
          </p>
        </div>
        <Button
          ref={createButtonRef}
          type="button"
          variant="primary"
          className="w-full shrink-0 sm:w-auto"
          onClick={() => {
            setActionError('');
            setDrawerState({ open: true, mode: 'create', combo: null });
          }}
        >
          + Tạo combo
        </Button>
      </header>

      <Toast message={toastMessage} />

      <Card className="min-w-0 space-y-4 p-5">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_200px_200px_auto] lg:items-end">
          <Input
            id="combo-search"
            label="Tìm kiếm combo"
            type="search"
            placeholder="Tìm theo tên hoặc mô tả…"
            value={searchDraft}
            onChange={(e) => setSearchDraft(e.target.value)}
          />
          <Select
            label="Lọc combo theo trạng thái"
            value={filters.status}
            options={COMBO_FILTER_STATUS_OPTIONS}
            onChange={(e) => updateFilters({ status: e.target.value, page: 1 })}
          />
          <Select
            label="Sắp xếp combo"
            value={sortValue}
            options={COMBO_SORT_OPTIONS}
            onChange={(e) => {
              const [nextSort, nextOrder] = e.target.value.split(':');
              updateFilters({ sort: nextSort, order: nextOrder, page: 1 });
            }}
          />
          {hasActiveFilters && (
            <Button
              type="button"
              variant="outline"
              className="w-full lg:w-auto"
              onClick={clearAllFilters}
            >
              Xóa bộ lọc
            </Button>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
          <h2 className="text-heading-sm font-bold text-foreground">
            Danh sách combo (<span className="tabular-nums">{totalItems}</span>)
          </h2>
          {combos.length > 0 && totalItems > combos.length && (
            <p className="text-small tabular-nums text-muted-foreground">
              Hiển thị {combos.length} / {totalItems} combo
            </p>
          )}
        </div>

        {actionError && (
          <div
            ref={errorBannerRef}
            tabIndex={-1}
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-destructive bg-surface p-3 text-small text-destructive focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
          >
            <span className="min-w-0 wrap-anywhere">{actionError}</span>
            <Button type="button" variant="outline" onClick={() => setActionError('')}>
              Đóng
            </Button>
          </div>
        )}

        {combosQuery.isLoading ? (
          <LoadingState label="Đang tải combo…" />
        ) : combosQuery.isError ? (
          <ErrorState message={combosQuery.error.message} onRetry={() => combosQuery.refetch()} />
        ) : combos.length === 0 ? (
          hasActiveFilters ? (
            <div className="space-y-3">
              <EmptyState
                title="Không tìm thấy combo phù hợp"
                description="Hãy thử đổi từ khóa tìm kiếm hoặc xóa bộ lọc hiện tại."
              />
              <div className="flex justify-center">
                <Button type="button" variant="outline" onClick={clearAllFilters}>
                  Xóa bộ lọc
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <EmptyState title="Chưa có combo" description="Hãy tạo combo đầu tiên để bắt đầu." />
              <div className="flex justify-center">
                <Button
                  type="button"
                  variant="primary"
                  onClick={() => setDrawerState({ open: true, mode: 'create', combo: null })}
                >
                  + Tạo combo
                </Button>
              </div>
            </div>
          )
        ) : (
          <Table compact label="Danh sách combo" className="cine-catalog-rows">
            <TableCaption className="sr-only">Danh sách combo bắp nước</TableCaption>
            <TableHeader role="rowgroup">
              <TableRow role="row">
                <TableHead role="columnheader">Combo</TableHead>
                <TableHead role="columnheader">Thành phần</TableHead>
                <TableHead role="columnheader">Giá (VND)</TableHead>
                <TableHead role="columnheader">Trạng thái</TableHead>
                <TableHead role="columnheader">Thao tác</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody role="rowgroup">
              {combos.map((combo) => {
                const nextStatus = combo.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE';
                const statusLabel = COMBO_STATUS_LABELS[combo.status] ?? combo.status;
                const isTogglingThis =
                  toggleStatusMutation.isPending && confirmTarget?.id === combo.id;
                return (
                  <TableRow role="row" key={combo.id}>
                    <TableCell role="cell">
                      <div className="flex items-center gap-3">
                        {isSafeComboImageUrl(combo.imageUrl) && (
                          <img
                            src={combo.imageUrl.trim()}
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
                            <p className="line-clamp-2 text-metadata text-muted-foreground">
                              {combo.description}
                            </p>
                          )}
                        </div>
                      </div>
                    </TableCell>
                    <TableCell role="cell" className="cine-compact-full">
                      <ul className="list-disc space-y-0.5 pl-4 text-small text-foreground">
                        {(combo.items ?? []).map((item) => (
                          <li key={item.id ?? item.itemName} className="tabular-nums">
                            {item.quantity} × {item.itemName}
                          </li>
                        ))}
                      </ul>
                    </TableCell>
                    <TableCell role="cell" className="font-bold tabular-nums text-primary">
                      {formatVnd(combo.priceVnd)}
                    </TableCell>
                    <TableCell role="cell">
                      <Badge className={statusBadgeClass(combo.status)}>{statusLabel}</Badge>
                    </TableCell>
                    <TableCell role="cell">
                      <RowActions label={combo.name}>
                        <Button
                          type="button"
                          variant="outline"
                          disabled={toggleStatusMutation.isPending}
                          onClick={() => {
                            setActionError('');
                            setDrawerState({ open: true, mode: 'edit', combo });
                          }}
                        >
                          Sửa
                        </Button>
                        <Button
                          type="button"
                          variant={combo.status === 'ACTIVE' ? 'outline' : 'secondary'}
                          loading={isTogglingThis}
                          disabled={toggleStatusMutation.isPending && !isTogglingThis}
                          onClick={() =>
                            setConfirmTarget({
                              id: combo.id,
                              name: combo.name,
                              nextStatus,
                            })
                          }
                        >
                          {isTogglingThis
                            ? 'Đang xử lý…'
                            : combo.status === 'ACTIVE'
                              ? 'Ngừng bán'
                              : 'Mở bán'}
                        </Button>
                      </RowActions>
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
            page={filters.page}
            totalPages={totalPages}
            onPageChange={(nextPage) => updateFilters({ page: nextPage })}
            disabled={combosQuery.isFetching}
          />
        )}
      </Card>

      <ComboFormDrawer
        open={drawerState.open}
        mode={drawerState.mode}
        initialCombo={drawerState.combo}
        submitting={isDrawerSubmitting}
        returnFocusRef={createButtonRef}
        onClose={() => setDrawerState({ open: false, mode: 'create', combo: null })}
        onSubmit={(payload) =>
          drawerState.mode === 'edit' && drawerState.combo?.id
            ? updateMutation.mutateAsync({ id: drawerState.combo.id, payload })
            : createMutation.mutateAsync(payload)
        }
      />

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
            ? `Chuyển combo "${confirmTarget.name}" sang trạng thái ${
                COMBO_STATUS_LABELS[confirmTarget.nextStatus] ?? confirmTarget.nextStatus
              }?`
            : ''
        }
        confirmLabel={confirmTarget?.nextStatus === 'INACTIVE' ? 'Ngừng bán' : 'Mở bán'}
      />
    </div>
  );
}
