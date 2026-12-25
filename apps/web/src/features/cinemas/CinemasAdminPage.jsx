import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { Button } from '../../components/ui/button.jsx';
import {
  cinemaQueryKeys,
  createCinema,
  createCluster,
  listAdminClusters,
  listCinemas,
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

export function CinemasAdminPage({ accessToken } = {}) {
  const queryClient = useQueryClient();
  const [clustersPage, setClustersPage] = useState(1);
  const [cinemasPage, setCinemasPage] = useState(1);
  const [selectedClusterId, setSelectedClusterId] = useState('');
  const [cinemaStatusFilter, setCinemaStatusFilter] = useState('');
  const [actionError, setActionError] = useState('');

  const clustersQuery = useQuery({
    queryKey: cinemaQueryKeys.clusters({ page: clustersPage, pageSize: 50 }, accessToken),
    queryFn: () => listAdminClusters({ page: clustersPage, pageSize: 50 }, accessToken),
  });

  const cinemasQuery = useQuery({
    queryKey: cinemaQueryKeys.cinemas(
      {
        page: cinemasPage,
        pageSize: 50,
        clusterId: selectedClusterId || undefined,
        status: cinemaStatusFilter || undefined,
      },
      accessToken,
    ),
    queryFn: () =>
      listCinemas(
        {
          page: cinemasPage,
          pageSize: 50,
          clusterId: selectedClusterId || undefined,
          status: cinemaStatusFilter || undefined,
        },
        accessToken,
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
      queryClient.invalidateQueries({ queryKey: cinemaQueryKeys.all });
    },
    onError: (err) => setActionError(err.message),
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
      queryClient.invalidateQueries({ queryKey: cinemaQueryKeys.all });
    },
    onError: (err) => setActionError(err.message),
  });

  const clusters = clustersQuery.data?.data ?? [];
  const clustersTotalPages = clustersQuery.data?.meta?.totalPages ?? 1;
  const cinemas = cinemasQuery.data?.data ?? [];
  const cinemasTotalPages = cinemasQuery.data?.meta?.totalPages ?? 1;

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Quản lý Cụm rạp &amp; Rạp chiếu</h1>
          <p className="text-sm text-muted">
            Quản trị cấu trúc cụm rạp, rạp chiếu và trạng thái hoạt động.
          </p>
        </div>
      </header>

      {actionError && (
        <div
          role="alert"
          className="rounded-lg border border-destructive bg-surface p-4 text-sm text-destructive"
        >
          {actionError}
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className="space-y-4 rounded-xl border border-border bg-surface p-5">
          <h2 className="text-lg font-semibold">Cụm rạp ({clusters.length})</h2>
          <form
            className="grid grid-cols-1 gap-3 sm:grid-cols-2"
            onSubmit={clusterForm.handleSubmit((vals) => createClusterMutation.mutate(vals))}
          >
            <div>
              <label htmlFor="cluster-code" className="block text-xs font-medium text-muted">
                Mã cụm rạp
              </label>
              <input
                id="cluster-code"
                className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
                placeholder="VD: HCM-CENTRAL"
                {...clusterForm.register('code')}
              />
              {clusterForm.formState.errors.code && (
                <p className="mt-1 text-xs text-destructive">
                  {clusterForm.formState.errors.code.message}
                </p>
              )}
            </div>
            <div>
              <label htmlFor="cluster-name" className="block text-xs font-medium text-muted">
                Tên cụm rạp
              </label>
              <input
                id="cluster-name"
                className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
                placeholder="VD: Cinebook TP.HCM Trung Tâm"
                {...clusterForm.register('name')}
              />
              {clusterForm.formState.errors.name && (
                <p className="mt-1 text-xs text-destructive">
                  {clusterForm.formState.errors.name.message}
                </p>
              )}
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="cluster-address" className="block text-xs font-medium text-muted">
                Địa chỉ (tùy chọn)
              </label>
              <input
                id="cluster-address"
                className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
                {...clusterForm.register('address')}
              />
            </div>
            <div className="sm:col-span-2">
              <Button type="submit" disabled={createClusterMutation.isPending}>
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
            <ul className="divide-y divide-border">
              {clusters.map((cluster) => (
                <li
                  key={cluster.id}
                  className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div>
                    <p className="font-semibold text-foreground">
                      {cluster.name}{' '}
                      <span className="text-xs font-normal text-muted">({cluster.code})</span>
                    </p>
                    {cluster.address && <p className="text-xs text-muted">{cluster.address}</p>}
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      className={
                        cluster.status === 'ACTIVE'
                          ? 'rounded-full border border-success-foreground bg-surface px-2.5 py-0.5 text-xs font-medium text-success-foreground'
                          : 'rounded-full bg-background px-2.5 py-0.5 text-xs font-medium text-muted'
                      }
                    >
                      {cluster.status}
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={toggleClusterStatusMutation.isPending}
                      onClick={() =>
                        toggleClusterStatusMutation.mutate({
                          id: cluster.id,
                          status: cluster.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE',
                        })
                      }
                    >
                      {cluster.status === 'ACTIVE' ? 'Vô hiệu hóa' : 'Kích hoạt'}
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {clustersTotalPages > 1 && (
            <nav
              aria-label="Phân trang cụm rạp"
              className="flex items-center justify-between border-t border-border pt-3 text-xs text-muted"
            >
              <span>
                Trang {clustersPage} / {clustersTotalPages}
              </span>
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={clustersPage <= 1}
                  onClick={() => setClustersPage((p) => Math.max(1, p - 1))}
                >
                  Trang trước
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={clustersPage >= clustersTotalPages}
                  onClick={() => setClustersPage((p) => Math.min(clustersTotalPages, p + 1))}
                >
                  Trang sau
                </Button>
              </div>
            </nav>
          )}
        </section>

        <section className="space-y-4 rounded-xl border border-border bg-surface p-5">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <h2 className="text-lg font-semibold">Rạp chiếu ({cinemas.length})</h2>
            <select
              aria-label="Lọc rạp theo cụm"
              className="rounded-lg border border-border bg-surface px-3 py-1.5 text-sm"
              value={selectedClusterId}
              onChange={(e) => {
                setSelectedClusterId(e.target.value);
                setCinemasPage(1);
              }}
            >
              <option value="">Tất cả cụm rạp</option>
              {clusters.map((cl) => (
                <option key={cl.id} value={cl.id}>
                  {cl.name}
                </option>
              ))}
            </select>
            <select
              aria-label="Lọc rạp theo trạng thái"
              className="rounded-lg border border-border bg-surface px-3 py-1.5 text-sm"
              value={cinemaStatusFilter}
              onChange={(e) => {
                setCinemaStatusFilter(e.target.value);
                setCinemasPage(1);
              }}
            >
              <option value="">Tất cả trạng thái</option>
              <option value="ACTIVE">ACTIVE</option>
              <option value="INACTIVE">INACTIVE</option>
            </select>
          </div>

          <form
            className="grid grid-cols-1 gap-3 sm:grid-cols-2"
            onSubmit={cinemaForm.handleSubmit((vals) => createCinemaMutation.mutate(vals))}
          >
            <div>
              <label htmlFor="cinema-cluster" className="block text-xs font-medium text-muted">
                Cụm rạp
              </label>
              <select
                id="cinema-cluster"
                className="mt-1 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm"
                {...cinemaForm.register('clusterId')}
              >
                <option value="">-- Chọn cụm rạp --</option>
                {clusters.map((cl) => (
                  <option key={cl.id} value={cl.id}>
                    {cl.name}
                  </option>
                ))}
              </select>
              {cinemaForm.formState.errors.clusterId && (
                <p className="mt-1 text-xs text-destructive">
                  {cinemaForm.formState.errors.clusterId.message}
                </p>
              )}
            </div>
            <div>
              <label htmlFor="cinema-name" className="block text-xs font-medium text-muted">
                Tên rạp
              </label>
              <input
                id="cinema-name"
                className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
                placeholder="VD: Cinebook Nguyễn Trãi"
                {...cinemaForm.register('name')}
              />
              {cinemaForm.formState.errors.name && (
                <p className="mt-1 text-xs text-destructive">
                  {cinemaForm.formState.errors.name.message}
                </p>
              )}
            </div>
            <div>
              <label htmlFor="cinema-address" className="block text-xs font-medium text-muted">
                Địa chỉ rạp
              </label>
              <input
                id="cinema-address"
                className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
                {...cinemaForm.register('address')}
              />
              {cinemaForm.formState.errors.address && (
                <p className="mt-1 text-xs text-destructive">
                  {cinemaForm.formState.errors.address.message}
                </p>
              )}
            </div>
            <div>
              <label htmlFor="cinema-phone" className="block text-xs font-medium text-muted">
                Số điện thoại
              </label>
              <input
                id="cinema-phone"
                className="mt-1 w-full rounded-lg border border-border px-3 py-2 text-sm"
                {...cinemaForm.register('phone')}
              />
            </div>
            <div className="sm:col-span-2">
              <Button type="submit" disabled={createCinemaMutation.isPending}>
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
            <ul className="divide-y divide-border">
              {cinemas.map((cinema) => (
                <li
                  key={cinema.id}
                  className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div>
                    <p className="font-semibold text-foreground">{cinema.name}</p>
                    <p className="text-xs text-muted">
                      {cinema.address}
                      {cinema.phone ? ` · ${cinema.phone}` : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      className={
                        cinema.status === 'ACTIVE'
                          ? 'rounded-full border border-success-foreground bg-surface px-2.5 py-0.5 text-xs font-medium text-success-foreground'
                          : 'rounded-full bg-background px-2.5 py-0.5 text-xs font-medium text-muted'
                      }
                    >
                      {cinema.status}
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={toggleCinemaStatusMutation.isPending}
                      onClick={() =>
                        toggleCinemaStatusMutation.mutate({
                          id: cinema.id,
                          status: cinema.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE',
                        })
                      }
                    >
                      {cinema.status === 'ACTIVE' ? 'Vô hiệu hóa' : 'Kích hoạt'}
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {cinemasTotalPages > 1 && (
            <nav
              aria-label="Phân trang rạp chiếu"
              className="flex items-center justify-between border-t border-border pt-3 text-xs text-muted"
            >
              <span>
                Trang {cinemasPage} / {cinemasTotalPages}
              </span>
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={cinemasPage <= 1}
                  onClick={() => setCinemasPage((p) => Math.max(1, p - 1))}
                >
                  Trang trước
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={cinemasPage >= cinemasTotalPages}
                  onClick={() => setCinemasPage((p) => Math.min(cinemasTotalPages, p + 1))}
                >
                  Trang sau
                </Button>
              </div>
            </nav>
          )}
        </section>
      </div>
    </div>
  );
}
