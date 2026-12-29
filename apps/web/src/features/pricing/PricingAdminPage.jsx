import { useRef, useState } from 'react';
import { Calculator, Plus, Search } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { RowActions } from '../../components/ui/row-actions.jsx';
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
import {
  cinemaQueryKeys,
  getAuthCacheScope,
  listAdminCinemas,
  listAdminClusters,
} from '../cinemas/index.js';
import { PricingQuoteDrawer } from './PricingQuoteDrawer.jsx';
import { PricingRuleDialog } from './PricingRuleDialog.jsx';
import { listPricingRules, pricingQueryKeys, updatePricingRule } from './pricing.api.js';
import {
  anyFormat,
  formatOptions,
  formatRulePrice,
  ruleValidity,
  scopeName,
  scopeOptions,
  SEAT_LABELS,
  STATUS_LABELS,
  validityDescription,
} from './pricing-presentation.js';

const STATUS_OPTIONS = [
  { value: '', label: 'Tất cả trạng thái' },
  ...Object.entries(STATUS_LABELS).map(([value, label]) => ({ value, label })),
];

const VALIDITY_COLORS = {
  success: 'border border-success-foreground/45 bg-success-foreground/10 text-success-foreground',
  warning: 'border border-warning-foreground/45 bg-warning-foreground/10 text-warning-foreground',
  muted: 'border border-border bg-background text-muted-foreground',
};

async function listScopeOptions(fetchPage, accessToken) {
  const params = { sort: 'name', pageSize: 100 };
  const first = await fetchPage({ ...params, page: 1 }, accessToken);
  const items = [...first.data];
  for (let page = 2; page <= (first.meta?.totalPages ?? 1); page += 1) {
    const result = await fetchPage({ ...params, page }, accessToken);
    items.push(...result.data);
  }
  return items;
}

function usePricingCatalog(accessToken) {
  const query = useQuery({
    queryKey: [...cinemaQueryKeys.all, 'pricing-catalog', getAuthCacheScope(accessToken)],
    queryFn: async () => {
      const [cinemas, clusters] = await Promise.all([
        listScopeOptions(listAdminCinemas, accessToken),
        listScopeOptions(listAdminClusters, accessToken),
      ]);
      return { cinemas, clusters };
    },
  });
  const { cinemas = [], clusters = [] } = query.data ?? {};
  const inactiveClusters = new Set(
    clusters.filter(({ status }) => status === 'INACTIVE').map(({ id }) => id),
  );
  return {
    cinemas,
    clusters,
    activeCinemaIds: new Set(
      cinemas
        .filter((cinema) => cinema.status === 'ACTIVE' && !inactiveClusters.has(cinema.clusterId))
        .map(({ id }) => id),
    ),
    pending: query.isPending,
    failed: query.isError,
    retry: query.refetch,
  };
}

function validOption(value, options) {
  return options.some((option) => option.value === value) ? value : '';
}

function RuleFilters({ q, scopeType, format, status, onFilter }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(18rem,2fr)_repeat(3,minmax(0,1fr))]">
      <form
        key={q}
        className="flex items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          onFilter('q', new FormData(event.currentTarget).get('q').trim());
        }}
      >
        <div className="min-w-0 flex-1">
          <Input label="Tìm quy tắc" name="q" defaultValue={q} placeholder="Tên quy tắc giá" />
        </div>
        <Button type="submit" variant="outline" aria-label="Tìm theo tên quy tắc" className="px-3">
          <Search size={18} aria-hidden="true" />
        </Button>
      </form>
      <Select
        label="Phạm vi"
        value={scopeType}
        options={[{ value: '', label: 'Tất cả phạm vi' }, ...scopeOptions]}
        onChange={(event) => onFilter('scopeType', event.target.value)}
      />
      <Select
        label="Định dạng"
        value={format}
        options={[{ value: '', label: 'Tất cả định dạng' }, ...formatOptions]}
        onChange={(event) => onFilter('format', event.target.value)}
      />
      <Select
        label="Bật hoặc tắt"
        value={status}
        options={STATUS_OPTIONS}
        onChange={(event) => onFilter('status', event.target.value)}
      />
    </div>
  );
}

function PricingTable({ rules, catalog, onEdit, onToggle }) {
  const now = Date.now();
  return (
    <Table label="Danh sách quy tắc giá" role="table" compact className="cine-catalog-rows">
      <TableCaption className="sr-only">Danh sách quy tắc giá vé</TableCaption>
      <TableHeader role="rowgroup">
        <TableRow role="row">
          <TableHead role="columnheader">Quy tắc và phạm vi</TableHead>
          <TableHead role="columnheader">Loại ghế và định dạng</TableHead>
          <TableHead role="columnheader" className="text-right">
            Giá
          </TableHead>
          <TableHead role="columnheader">Hiệu lực</TableHead>
          <TableHead role="columnheader">Thao tác</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody role="rowgroup">
        {rules.map((rule) => {
          const validity = ruleValidity(rule, now);
          return (
            <TableRow role="row" key={rule.id}>
              <TableCell role="cell">
                <p className="font-semibold wrap-anywhere">{rule.name}</p>
                <p className="mt-1 text-small text-muted-foreground">
                  {scopeName(rule, catalog.cinemas, catalog.clusters)} · Ưu tiên {rule.priority}
                </p>
              </TableCell>
              <TableCell role="cell">
                <p>{SEAT_LABELS[rule.seatTypeCode]}</p>
                <p className="mt-1 text-small text-muted-foreground">
                  {rule.format ?? anyFormat.label}
                </p>
              </TableCell>
              <TableCell role="cell" className="text-right font-bold tabular-nums text-primary">
                {formatRulePrice(rule.priceVnd, rule.seatTypeCode)}
              </TableCell>
              <TableCell role="cell" className="cine-compact-full">
                <Badge className={VALIDITY_COLORS[validity.tone]}>{validity.label}</Badge>
                <p className="mt-1 whitespace-pre-line text-small tabular-nums text-muted-foreground">
                  {validityDescription(rule)}
                </p>
              </TableCell>
              <TableCell role="cell">
                <RowActions label={rule.name}>
                  <Button type="button" variant="outline" onClick={() => onEdit(rule)}>
                    Sửa
                  </Button>
                  <Button type="button" variant="ghost" onClick={() => onToggle(rule)}>
                    {rule.status === 'ACTIVE' ? 'Tắt quy tắc' : 'Bật quy tắc'}
                  </Button>
                </RowActions>
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

export function PricingAdminPage({ accessToken } = {}) {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const [editor, setEditor] = useState(null);
  const [quoteOpen, setQuoteOpen] = useState(false);
  const [confirmTarget, setConfirmTarget] = useState(null);
  const [feedback, setFeedback] = useState('');
  const addRuleRef = useRef(null);
  const catalog = usePricingCatalog(accessToken);

  const pageParam = Number(searchParams.get('page'));
  const page = Number.isSafeInteger(pageParam) && pageParam >= 1 ? pageParam : 1;
  const q = searchParams.get('q')?.trim() ?? '';
  const scopeType = validOption(searchParams.get('scopeType'), scopeOptions);
  const format = validOption(searchParams.get('format'), formatOptions);
  const status = validOption(searchParams.get('status'), STATUS_OPTIONS);
  const params = { page, pageSize: 20, q, scopeType, format, status };
  const rulesQuery = useQuery({
    queryKey: pricingQueryKeys.rules(params, accessToken),
    queryFn: () => listPricingRules(params, accessToken),
  });
  const toggleStatus = useMutation({
    mutationFn: (rule) =>
      updatePricingRule(
        rule.id,
        {
          status: rule.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE',
        },
        accessToken,
      ),
    onSuccess(_, rule) {
      setConfirmTarget(null);
      setFeedback(rule.status === 'ACTIVE' ? 'Đã tắt quy tắc giá.' : 'Đã bật quy tắc giá.');
      queryClient.invalidateQueries({ queryKey: pricingQueryKeys.all });
    },
  });

  function changeParam(name, value) {
    const next = new URLSearchParams(searchParams);
    if (value) next.set(name, value);
    else next.delete(name);
    if (name !== 'page') next.delete('page');
    setSearchParams(next);
  }

  function openEditor(rule) {
    setFeedback('');
    setEditor({ rule });
  }

  function setToggleTarget(rule) {
    toggleStatus.reset();
    setFeedback('');
    setConfirmTarget(rule);
  }

  const rules = rulesQuery.data?.data ?? [];
  const meta = rulesQuery.data?.meta;
  const filtered = Boolean(q || scopeType || format || status);
  const disabling = confirmTarget?.status === 'ACTIVE';

  return (
    <div className="min-w-0 space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-heading-md font-bold text-foreground">Quản lý giá vé</h1>
          <p className="text-small text-muted-foreground">
            Thiết lập giá theo rạp, định dạng chiếu và loại ghế.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => setQuoteOpen(true)}>
            <Calculator size={18} className="mr-2" aria-hidden="true" />
            Tra giá áp dụng
          </Button>
          <Button ref={addRuleRef} onClick={() => openEditor(null)}>
            <Plus size={18} className="mr-2" aria-hidden="true" />
            Thêm quy tắc
          </Button>
        </div>
      </header>

      <Card className="min-w-0 space-y-4 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-heading-sm font-bold">Danh sách quy tắc giá</h2>
          {feedback && (
            <p role="status" className="text-small text-success-foreground">
              {feedback}
            </p>
          )}
        </div>
        <RuleFilters
          q={q}
          scopeType={scopeType}
          format={format}
          status={status}
          onFilter={changeParam}
        />
        {catalog.failed && (
          <ErrorState message="Không thể tải tên rạp và cụm rạp." onRetry={catalog.retry} />
        )}
        {rulesQuery.isPending ? (
          <LoadingState label="Đang tải bảng giá…" />
        ) : rulesQuery.isError ? (
          <ErrorState message={rulesQuery.error.message} onRetry={() => rulesQuery.refetch()} />
        ) : rules.length === 0 ? (
          <div className="space-y-3">
            <EmptyState
              title={
                filtered || page > 1 ? 'Không có quy tắc trên trang này' : 'Chưa có quy tắc giá'
              }
              description={filtered ? 'Thử thay đổi từ khóa hoặc bộ lọc.' : undefined}
            />
            {page > 1 && (
              <Button variant="outline" onClick={() => changeParam('page', '')}>
                Về trang đầu
              </Button>
            )}
          </div>
        ) : (
          <PricingTable
            rules={rules}
            catalog={catalog}
            onEdit={openEditor}
            onToggle={setToggleTarget}
          />
        )}
        {meta && (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-small tabular-nums text-muted-foreground">
              {meta.totalItems ?? rules.length} quy tắc giá
            </p>
            {meta.totalPages > 1 && (
              <Pagination
                label="Phân trang quy tắc giá"
                page={page}
                totalPages={meta.totalPages}
                onPageChange={(nextPage) =>
                  changeParam('page', nextPage > 1 ? String(nextPage) : '')
                }
                disabled={rulesQuery.isFetching}
              />
            )}
          </div>
        )}
      </Card>

      {editor && (
        <PricingRuleDialog
          rule={editor.rule}
          catalog={catalog}
          accessToken={accessToken}
          onClose={() => setEditor(null)}
          onSave={(message) => {
            setEditor(null);
            setFeedback(message);
          }}
        />
      )}
      {quoteOpen && (
        <PricingQuoteDrawer
          catalog={catalog}
          rules={rules}
          accessToken={accessToken}
          onClose={() => setQuoteOpen(false)}
        />
      )}
      <ConfirmDialog
        open={Boolean(confirmTarget)}
        onClose={() => setConfirmTarget(null)}
        onConfirm={() => {
          if (confirmTarget && !toggleStatus.isPending) toggleStatus.mutate(confirmTarget);
        }}
        returnFocusRef={addRuleRef}
        loading={toggleStatus.isPending}
        variant={disabling ? 'destructive' : 'primary'}
        title={disabling ? 'Tắt quy tắc giá' : 'Bật quy tắc giá'}
        description={
          <span>
            {disabling
              ? 'Quy tắc sẽ ngừng được xét khi tính giá. '
              : 'Quy tắc sẽ được xét khi tính giá trong thời gian hiệu lực. '}
            <strong>{confirmTarget?.name}</strong>
            {toggleStatus.isError && (
              <span role="alert" className="mt-2 block text-destructive">
                {toggleStatus.error.message}
              </span>
            )}
          </span>
        }
        confirmLabel={disabling ? 'Tắt quy tắc' : 'Bật quy tắc'}
      />
    </div>
  );
}
