import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { Plus, Pencil } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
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
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table.jsx';
import {
  cinemaQueryKeys,
  listAdminCinemas,
  listAdminClusters,
  updateCinema,
  updateCluster,
} from './cinemas.api.js';
import { CinemaEditor } from './CinemaEditor.jsx';

const pageSize = 50;
const statuses = [
  { value: '', label: 'Tất cả trạng thái' },
  { value: 'ACTIVE', label: 'Đang hoạt động' },
  { value: 'INACTIVE', label: 'Ngừng hoạt động' },
];
function normalize(value) {
  return value.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replaceAll('đ', 'd');
}

// The admin API supports structured filters only. Fetch remaining pages once per filter for text search.
async function allPages(fetchPage) {
  const first = await fetchPage(1);
  const data = [...first.data];
  for (let page = 2; page <= first.meta?.totalPages; page++)
    data.push(...(await fetchPage(page)).data);
  return { data, meta: first.meta };
}

function DirectoryTable({ rows, cluster, clusterNames, onEdit, onToggle }) {
  return (
    <Table
      compact
      label={cluster ? 'Danh sách cụm rạp' : 'Danh sách rạp chiếu'}
      className="cine-catalog-rows table-fixed [overflow-wrap:anywhere]"
    >
      <TableHeader role="rowgroup">
        <TableRow role="row">
          <TableHead role="columnheader">{cluster ? 'Cụm rạp' : 'Rạp chiếu'}</TableHead>
          <TableHead role="columnheader">Địa chỉ</TableHead>
          <TableHead role="columnheader" className="w-44">
            Trạng thái
          </TableHead>
          <TableHead role="columnheader" className="w-36 text-right xl:w-56">
            Thao tác
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody role="rowgroup">
        {rows.map((row) => {
          const active = row.status === 'ACTIVE';
          return (
            <TableRow role="row" key={row.id}>
              <TableCell role="cell" className="align-middle">
                <div className="font-bold">{row.name}</div>
                <div className="text-small text-muted-foreground">
                  {cluster ? '(' + row.code + ')' : (clusterNames.get(row.clusterId) ?? '—')}
                </div>
                {row.phone && <div className="text-small text-muted-foreground">{row.phone}</div>}
              </TableCell>
              <TableCell role="cell" className="cine-compact-full align-middle">
                {row.address || '—'}
              </TableCell>
              <TableCell role="cell" className="align-middle">
                <Badge
                  className={
                    active
                      ? 'w-fit border border-success-foreground bg-surface text-success-foreground'
                      : 'w-fit border border-border bg-surface text-muted-foreground'
                  }
                >
                  {active ? 'Đang hoạt động' : 'Ngừng hoạt động'}
                </Badge>
              </TableCell>
              <TableCell role="cell" className="align-middle">
                <RowActions label={row.name}>
                  <Button
                    variant="ghost"
                    className="gap-1 px-3"
                    aria-label={'Sửa ' + row.name}
                    onClick={() => onEdit(row)}
                  >
                    <Pencil size={15} aria-hidden="true" />
                    Sửa
                  </Button>
                  <Button
                    variant={active ? 'outline' : 'secondary'}
                    className="px-3"
                    onClick={() => onToggle(row)}
                  >
                    {active ? 'Vô hiệu hóa' : 'Kích hoạt'}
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

export function CinemasAdminPage({ accessToken } = {}) {
  const client = useQueryClient();
  const [params, setParams] = useSearchParams();
  const cluster = params.get('tab') === 'clusters';
  const noun = cluster ? 'cụm rạp' : 'rạp chiếu';
  const page = Math.max(1, parseInt(params.get('page'), 10) || 1);
  const search = params.get('q') || '';
  const keyword = normalize(search.trim());
  const clusterId = cluster ? '' : params.get('clusterId') || '';
  const status = statuses.find((item) => item.value === params.get('status'))?.value || '';
  const [editor, setEditor] = useState(null);
  const [target, setTarget] = useState(null);
  const deactivate = target?.status === 'ACTIVE';
  function change(key, value) {
    const next = new URLSearchParams(params);
    next.delete('page');
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: key === 'q', preventScrollReset: true });
  }
  const clusters = useQuery({
    queryKey: cinemaQueryKeys.clusters({ allPages: true, pageSize }, accessToken),
    queryFn: () => allPages((page) => listAdminClusters({ page, pageSize }, accessToken)),
  });
  const filters = { clusterId, status, pageSize };
  const cinemas = useQuery({
    queryKey: cinemaQueryKeys.adminCinemas(
      { ...filters, ...(keyword ? { allPages: true } : { page }) },
      accessToken,
    ),
    queryFn: ({ signal }) => {
      const fetchPage = (page) => listAdminCinemas({ ...filters, page }, accessToken, { signal });
      return keyword ? allPages(fetchPage) : fetchPage(page);
    },
    enabled: !cluster,
  });
  const options = (clusters.data?.data ?? []).map((row) => ({ value: row.id, label: row.name }));
  const query = cluster ? clusters : cinemas;
  const local = cluster || Boolean(keyword);
  const results = (query.data?.data ?? []).filter(
    (row) =>
      (!cluster || !status || row.status === status) &&
      (!keyword || normalize([row.name, row.address, row.code].join(' ')).includes(keyword)),
  );
  const pages = local ? Math.ceil(results.length / pageSize) : (query.data?.meta?.totalPages ?? 0);
  const rows = local ? results.slice((page - 1) * pageSize, page * pageSize) : results;
  function refresh() {
    setEditor(null);
    setTarget(null);
    return client.invalidateQueries({ queryKey: cinemaQueryKeys.all });
  }
  const toggle = useMutation({
    mutationFn: () =>
      (cluster ? updateCluster : updateCinema)(
        target.id,
        { status: deactivate ? 'INACTIVE' : 'ACTIVE' },
        accessToken,
      ),
    onSuccess: refresh,
  });
  const tabIndex = cluster ? 1 : 0;
  function selectTab(index) {
    setParams(index ? { tab: 'clusters' } : {}, { preventScrollReset: true });
  }
  return (
    <div className="min-w-0 space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-heading-md font-bold text-foreground">Quản lý rạp chiếu</h1>
        <Button
          className="gap-2"
          disabled={!cluster && !options.length}
          onClick={() => setEditor({})}
        >
          <Plus size={18} aria-hidden="true" />
          Thêm {noun}
        </Button>
      </header>
      <Card className="min-w-0 space-y-4 p-5">
        <div role="tablist" aria-label="Danh mục rạp" className="flex gap-6 border-b border-border">
          {['Rạp chiếu', 'Cụm rạp'].map((label, index) => (
            <button
              key={label}
              role="tab"
              id={'directory-' + index}
              aria-controls="directory-panel"
              aria-selected={index === tabIndex}
              tabIndex={index === tabIndex ? 0 : -1}
              className="border-b-2 border-transparent px-1 pb-3 font-bold text-muted-foreground aria-selected:border-primary aria-selected:text-primary"
              onClick={() => selectTab(index)}
              onKeyDown={(event) => {
                const to = { ArrowLeft: 1 - index, ArrowRight: 1 - index, Home: 0, End: 1 }[
                  event.key
                ];
                if (to === undefined) return;
                event.preventDefault();
                event.currentTarget.parentElement.children[to].focus();
                selectTab(to);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <div
          id="directory-panel"
          role="tabpanel"
          aria-labelledby={'directory-' + tabIndex}
          className="space-y-4"
        >
          <div className="grid gap-3 sm:grid-cols-2 xl:flex xl:items-end">
            <div className="sm:col-span-2 xl:flex-1">
              <Input
                label="Tìm kiếm"
                type="search"
                placeholder={cluster ? 'Tên, mã hoặc địa chỉ cụm' : 'Tên hoặc địa chỉ rạp'}
                value={search}
                onChange={(e) => change('q', e.target.value)}
              />
            </div>
            {!cluster && (
              <div className="xl:w-64">
                <Select
                  label="Cụm rạp"
                  value={clusterId}
                  options={[{ value: '', label: 'Tất cả cụm rạp' }, ...options]}
                  onChange={(e) => change('clusterId', e.target.value)}
                />
              </div>
            )}
            <div className="xl:w-56">
              <Select
                label="Trạng thái"
                aria-label={cluster ? 'Lọc cụm theo trạng thái' : 'Lọc rạp theo trạng thái'}
                options={statuses}
                value={status}
                onChange={(e) => change('status', e.target.value)}
              />
            </div>
          </div>
          {clusters.isPending && <LoadingState label="Đang tải cụm rạp…" />}
          {clusters.isError && (
            <ErrorState message={clusters.error.message} onRetry={() => clusters.refetch()} />
          )}
          {!cluster && clusters.isSuccess && !options.length && (
            <Button variant="outline" onClick={() => selectTab(1)}>
              Tạo cụm rạp trước khi thêm rạp chiếu
            </Button>
          )}
          {!cluster && cinemas.isPending && <LoadingState label="Đang tải rạp chiếu…" />}
          {!cluster && cinemas.isError && (
            <ErrorState message={cinemas.error.message} onRetry={() => cinemas.refetch()} />
          )}
          {query.isSuccess &&
            (rows.length ? (
              <DirectoryTable
                rows={rows}
                cluster={cluster}
                clusterNames={new Map(options.map((o) => [o.value, o.label]))}
                onEdit={(record) => setEditor({ record })}
                onToggle={(record) => {
                  toggle.reset();
                  setTarget(record);
                }}
              />
            ) : (
              <EmptyState title={keyword ? 'Không tìm thấy ' + noun : 'Chưa có ' + noun} />
            ))}
          {(keyword || clusterId || status || (page > pages && page > 1)) && (
            <Button variant="ghost" onClick={() => selectTab(tabIndex)}>
              Xóa bộ lọc
            </Button>
          )}
          {pages > 1 && (
            <Pagination
              label={'Phân trang ' + noun}
              page={page}
              totalPages={pages}
              onPageChange={(value) => change('page', value)}
              disabled={query.isFetching}
            />
          )}
        </div>
      </Card>
      {editor && (
        <CinemaEditor
          cluster={cluster}
          record={editor.record}
          options={options}
          selectedClusterId={clusterId}
          accessToken={accessToken}
          onClose={() => setEditor(null)}
          onSaved={refresh}
        />
      )}
      <ConfirmDialog
        open={Boolean(target)}
        onClose={() => setTarget(null)}
        onConfirm={() => toggle.mutate()}
        loading={toggle.isPending}
        variant={deactivate ? 'destructive' : 'primary'}
        title={deactivate ? 'Xác nhận vô hiệu hóa' : 'Xác nhận kích hoạt lại'}
        description={
          <>
            {deactivate ? 'Vô hiệu hóa' : 'Kích hoạt lại'} {noun} “{target?.name}”?
            {toggle.isError && (
              <span className="block text-destructive" role="alert">
                {toggle.error.message}
              </span>
            )}
          </>
        }
        confirmLabel={deactivate ? 'Vô hiệu hóa' : 'Kích hoạt'}
      />
    </div>
  );
}
