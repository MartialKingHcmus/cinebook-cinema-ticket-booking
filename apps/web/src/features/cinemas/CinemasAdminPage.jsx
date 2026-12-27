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
import {
  cinemaQueryKeys,
  createCinema,
  createCluster,
  listAdminClusters,
  listAdminCinemas,
  updateCinema,
  updateCluster,
} from './cinemas.api.js';

const createClusterSchema = z.object({
  code: z.string().trim().min(1, 'Mã cụm rạp không được trống').max(64),
  name: z.string().trim().min(1, 'Tên cụm rạp không được trống').max(200),
  address: z.string().trim().max(500).optional(),
});

const createCinemaSchema = z.object({
  clusterId: z.string().uuid('Vui lòng chọn cụm rạp'),
  name: z.string().trim().min(1, 'Tên rạp không được trống').max(200),
  address: z.string().trim().min(1, 'Địa chỉ rạp không được trống').max(500),
  phone: z.string().trim().max(50).optional(),
});

function statusBadgeClass(status) {
  return status === 'ACTIVE'
    ? 'border border-success-foreground bg-surface text-success-foreground'
    : 'border border-border bg-background text-muted-foreground';
}

export function CinemasAdminPage({ accessToken } = {}) {
  const queryClient = useQueryClient();
  const [clustersPage, setClustersPage] = useState(1);
  const [cinemasPage, setCinemasPage] = useState(1);
  const [selectedClusterId, setSelectedClusterId] = useState('');
  const [cinemaStatusFilter, setCinemaStatusFilter] = useState('');
  const [actionError, setActionError] = useState('');
  const [confirmTarget, setConfirmTarget] = useState(null);

  const clustersQuery = useQuery({
    queryKey: cinemaQueryKeys.clusters({ page: clustersPage, pageSize: 50 }, accessToken),
    queryFn: () => listAdminClusters({ page: clustersPage, pageSize: 50 }, accessToken),
  });

  const cinemasQuery = useQuery({
    queryKey: cinemaQueryKeys.adminCinemas(
      {
        page: cinemasPage,
        pageSize: 50,
        clusterId: selectedClusterId || undefined,
        status: cinemaStatusFilter || undefined,
      },
      accessToken,
    ),
    queryFn: ({ signal }) =>
      listAdminCinemas(
        {
          page: cinemasPage,
          pageSize: 50,
          clusterId: selectedClusterId || undefined,
          status: cinemaStatusFilter || undefined,
        },
        accessToken,
        { signal },
      ),
  });

  const clusterForm = useForm({
    resolver: zodResolver(createClusterSchema),
    defaultValues: { code: '', name: '', address: '' },
  });

  const cinemaForm = useForm({
    resolver: zodResolver(createCinemaSchema),
    defaultValues: { clusterId: '', name: '', address: '', phone: '' },
  });

  const createClusterMutation = useMutation({
    mutationFn: (values) =>
      createCluster(
        { code: values.code, name: values.name, address: values.address || null },
        accessToken,
      ),
    onSuccess: () => {
      setActionError('');
      clusterForm.reset();
      queryClient.invalidateQueries({ queryKey: cinemaQueryKeys.all });
    },
    onError: (err) => setActionError(err.message),
  });

  const toggleClusterStatusMutation = useMutation({
    mutationFn: ({ id, status }) => updateCluster(id, { status }, accessToken),
    onSuccess: () => {
      setActionError('');
      setConfirmTarget(null);
      queryClient.invalidateQueries({ queryKey: cinemaQueryKeys.all });
    },
    onError: (err) => {
      setActionError(err.message);
      setConfirmTarget(null);
    },
  });

  const createCinemaMutation = useMutation({
    mutationFn: (values) =>
      createCinema(
        {
          clusterId: values.clusterId,
          name: values.name,
          address: values.address,
          phone: values.phone || null,
        },
        accessToken,
      ),
    onSuccess: () => {
      setActionError('');
      cinemaForm.reset();
      queryClient.invalidateQueries({ queryKey: cinemaQueryKeys.all });
    },
    onError: (err) => setActionError(err.message),
  });

  const toggleCinemaStatusMutation = useMutation({
    mutationFn: ({ id, status }) => updateCinema(id, { status }, accessToken),
    onSuccess: () => {
      setActionError('');
      setConfirmTarget(null);
      queryClient.invalidateQueries({ queryKey: cinemaQueryKeys.all });
    },
    onError: (err) => {
      setActionError(err.message);
      setConfirmTarget(null);
    },
  });

  const clusters = clustersQuery.data?.data ?? [];
  const clustersTotalPages = clustersQuery.data?.meta?.totalPages ?? 1;
  const cinemas = cinemasQuery.data?.data ?? [];
  const cinemasTotalPages = cinemasQuery.data?.meta?.totalPages ?? 1;
  const isStatusMutating =
    toggleClusterStatusMutation.isPending || toggleCinemaStatusMutation.isPending;

  const clusterFilterOptions = [
    { value: '', label: 'Tất cả cụm rạp' },
    ...clusters.map((cl) => ({ value: cl.id, label: cl.name })),
  ];

  const clusterSelectOptions = [
    { value: '', label: '-- Chọn cụm rạp --' },
    ...clusters.map((cl) => ({ value: cl.id, label: cl.name })),
  ];

  const statusFilterOptions = [
    { value: '', label: 'Tất cả trạng thái' },
    { value: 'ACTIVE', label: 'ACTIVE' },
    { value: 'INACTIVE', label: 'INACTIVE' },
  ];

  function handleConfirmStatusChange() {
    if (!confirmTarget || isStatusMutating) return;
    if (confirmTarget.kind === 'cluster') {
      toggleClusterStatusMutation.mutate({
        id: confirmTarget.id,
        status: confirmTarget.nextStatus,
      });
      return;
    }
    toggleCinemaStatusMutation.mutate({
      id: confirmTarget.id,
      status: confirmTarget.nextStatus,
    });
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-heading-md font-bold text-foreground">
            Quản lý Cụm rạp &amp; Rạp chiếu
          </h1>
          <p className="text-small text-muted-foreground">
            Quản trị cấu trúc cụm rạp, rạp chiếu và trạng thái hoạt động.
          </p>
        </div>
      </header>

      {actionError && (
        <div
          role="alert"
          className="rounded-control border border-destructive bg-surface p-4 text-small text-destructive"
        >
          {actionError}
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card className="min-w-0 space-y-4 p-5">
          <h2 className="text-heading-sm font-bold text-foreground">
            Cụm rạp (<span className="tabular-nums">{clusters.length}</span>)
          </h2>
          <form
            noValidate
            className="grid grid-cols-1 gap-4 sm:grid-cols-2"
            onSubmit={clusterForm.handleSubmit((vals) => createClusterMutation.mutate(vals))}
          >
            <Input
              id="cluster-code"
              label="Mã cụm rạp"
              placeholder="VD: HCM-CENTRAL"
              error={clusterForm.formState.errors.code?.message}
              {...clusterForm.register('code')}
            />
            <Input
              id="cluster-name"
              label="Tên cụm rạp"
              placeholder="VD: Cinebook TP.HCM Trung Tâm"
              error={clusterForm.formState.errors.name?.message}
              {...clusterForm.register('name')}
            />
            <div className="sm:col-span-2">
              <Input
                id="cluster-address"
                label="Địa chỉ (tùy chọn)"
                error={clusterForm.formState.errors.address?.message}
                {...clusterForm.register('address')}
              />
            </div>
            <div className="sm:col-span-2">
              <Button type="submit" loading={createClusterMutation.isPending}>
                {createClusterMutation.isPending ? 'Đang lưu…' : 'Thêm cụm rạp'}
              </Button>
            </div>
          </form>

          {clustersQuery.isLoading ? (
            <LoadingState label="Đang tải cụm rạp…" />
          ) : clustersQuery.isError ? (
            <ErrorState
              message={clustersQuery.error.message}
              onRetry={() => clustersQuery.refetch()}
            />
          ) : clusters.length === 0 ? (
            <EmptyState title="Chưa có cụm rạp" description="Hãy tạo cụm rạp đầu tiên ở trên." />
          ) : (
            <Table label="Danh sách cụm rạp" className="min-w-[42rem]">
              <TableCaption>Danh sách cụm rạp có thể cuộn ngang theo vùng.</TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead>Cụm rạp</TableHead>
                  <TableHead>Địa chỉ</TableHead>
                  <TableHead>Trạng thái</TableHead>
                  <TableHead>Thao tác</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {clusters.map((cluster) => {
                  const nextStatus = cluster.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE';
                  return (
                    <TableRow key={cluster.id}>
                      <TableCell>
                        <p className="font-semibold text-foreground">{cluster.name}</p>
                        <p className="text-metadata text-muted-foreground">({cluster.code})</p>
                      </TableCell>
                      <TableCell className="text-small text-muted-foreground">
                        {cluster.address || '—'}
                      </TableCell>
                      <TableCell>
                        <Badge className={statusBadgeClass(cluster.status)}>{cluster.status}</Badge>
                      </TableCell>
                      <TableCell>
                        <Button
                          type="button"
                          variant={cluster.status === 'ACTIVE' ? 'outline' : 'secondary'}
                          disabled={isStatusMutating}
                          onClick={() =>
                            setConfirmTarget({
                              kind: 'cluster',
                              id: cluster.id,
                              name: cluster.name,
                              nextStatus,
                            })
                          }
                        >
                          {cluster.status === 'ACTIVE' ? 'Vô hiệu hóa' : 'Kích hoạt'}
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
          {clustersTotalPages > 1 && (
            <Pagination
              label="Phân trang cụm rạp"
              page={clustersPage}
              totalPages={clustersTotalPages}
              onPageChange={setClustersPage}
              disabled={clustersQuery.isFetching}
            />
          )}
        </Card>

        <Card className="min-w-0 space-y-4 p-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <h2 className="text-heading-sm font-bold text-foreground">
              Rạp chiếu (<span className="tabular-nums">{cinemas.length}</span>)
            </h2>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <Select
                label="Lọc rạp theo cụm"
                value={selectedClusterId}
                options={clusterFilterOptions}
                onChange={(e) => {
                  setSelectedClusterId(e.target.value);
                  setCinemasPage(1);
                }}
              />
              <Select
                label="Lọc rạp theo trạng thái"
                value={cinemaStatusFilter}
                options={statusFilterOptions}
                onChange={(e) => {
                  setCinemaStatusFilter(e.target.value);
                  setCinemasPage(1);
                }}
              />
            </div>
          </div>

          <form
            noValidate
            className="grid grid-cols-1 gap-4 sm:grid-cols-2"
            onSubmit={cinemaForm.handleSubmit((vals) => createCinemaMutation.mutate(vals))}
          >
            <Select
              id="cinema-cluster"
              label="Cụm rạp"
              options={clusterSelectOptions}
              error={cinemaForm.formState.errors.clusterId?.message}
              {...cinemaForm.register('clusterId')}
            />
            <Input
              id="cinema-name"
              label="Tên rạp"
              placeholder="VD: Cinebook Nguyễn Trãi"
              error={cinemaForm.formState.errors.name?.message}
              {...cinemaForm.register('name')}
            />
            <Input
              id="cinema-address"
              label="Địa chỉ rạp"
              error={cinemaForm.formState.errors.address?.message}
              {...cinemaForm.register('address')}
            />
            <Input
              id="cinema-phone"
              label="Số điện thoại"
              error={cinemaForm.formState.errors.phone?.message}
              {...cinemaForm.register('phone')}
            />
            <div className="sm:col-span-2">
              <Button type="submit" loading={createCinemaMutation.isPending}>
                {createCinemaMutation.isPending ? 'Đang lưu…' : 'Thêm rạp chiếu'}
              </Button>
            </div>
          </form>

          {cinemasQuery.isLoading ? (
            <LoadingState label="Đang tải danh sách rạp…" />
          ) : cinemasQuery.isError ? (
            <ErrorState
              message={cinemasQuery.error.message}
              onRetry={() => cinemasQuery.refetch()}
            />
          ) : cinemas.length === 0 ? (
            <EmptyState title="Chưa có rạp chiếu" description="Hãy thêm rạp thuộc một cụm rạp." />
          ) : (
            <Table label="Danh sách rạp chiếu" className="min-w-[42rem]">
              <TableCaption>Danh sách rạp chiếu có thể cuộn ngang theo vùng.</TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead>Rạp chiếu</TableHead>
                  <TableHead>Liên hệ</TableHead>
                  <TableHead>Trạng thái</TableHead>
                  <TableHead>Thao tác</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {cinemas.map((cinema) => {
                  const nextStatus = cinema.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE';
                  return (
                    <TableRow key={cinema.id}>
                      <TableCell>
                        <p className="font-semibold text-foreground">{cinema.name}</p>
                        <p className="text-metadata text-muted-foreground">{cinema.address}</p>
                      </TableCell>
                      <TableCell className="text-small tabular-nums text-muted-foreground">
                        {cinema.phone || '—'}
                      </TableCell>
                      <TableCell>
                        <Badge className={statusBadgeClass(cinema.status)}>{cinema.status}</Badge>
                      </TableCell>
                      <TableCell>
                        <Button
                          type="button"
                          variant={cinema.status === 'ACTIVE' ? 'outline' : 'secondary'}
                          disabled={isStatusMutating}
                          onClick={() =>
                            setConfirmTarget({
                              kind: 'cinema',
                              id: cinema.id,
                              name: cinema.name,
                              nextStatus,
                            })
                          }
                        >
                          {cinema.status === 'ACTIVE' ? 'Vô hiệu hóa' : 'Kích hoạt'}
                        </Button>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
          {cinemasTotalPages > 1 && (
            <Pagination
              label="Phân trang rạp chiếu"
              page={cinemasPage}
              totalPages={cinemasTotalPages}
              onPageChange={setCinemasPage}
              disabled={cinemasQuery.isFetching}
            />
          )}
        </Card>
      </div>

      <ConfirmDialog
        open={Boolean(confirmTarget)}
        onClose={() => {
          if (!isStatusMutating) setConfirmTarget(null);
        }}
        onConfirm={handleConfirmStatusChange}
        loading={isStatusMutating}
        variant={confirmTarget?.nextStatus === 'INACTIVE' ? 'destructive' : 'primary'}
        title={
          confirmTarget?.nextStatus === 'INACTIVE'
            ? 'Xác nhận vô hiệu hóa'
            : 'Xác nhận kích hoạt lại'
        }
        description={
          confirmTarget
            ? `Chuyển ${confirmTarget.kind === 'cluster' ? 'cụm rạp' : 'rạp'} "${confirmTarget.name}" sang trạng thái ${confirmTarget.nextStatus}?`
            : ''
        }
        confirmLabel={confirmTarget?.nextStatus === 'INACTIVE' ? 'Vô hiệu hóa' : 'Kích hoạt'}
      />
    </div>
  );
}
