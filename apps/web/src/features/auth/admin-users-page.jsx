import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { Button } from '../../components/ui/button.jsx';
import { ConfirmDialog } from '../../components/ui/confirm-dialog.jsx';
import { Checkbox, Input, Select } from '../../components/ui/fields.jsx';
import { Pagination } from '../../components/ui/pagination.jsx';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table.jsx';
import { listAdminClusters } from '../cinemas/cinemas.api.js';
import { useAuthRuntime } from './auth-runtime-context.jsx';
import { authApi } from './auth.api.js';
import { authErrorMessage } from './auth-errors.js';
import { authQueryKeys } from './auth-query-keys.js';
import { adminUserRolesSchema, clusterAssignmentsSchema } from './auth.schemas.js';

const ROLE_OPTIONS = ['customer', 'staff', 'manager', 'admin'];
const STATUS_OPTIONS = ['PENDING_VERIFICATION', 'ACTIVE', 'LOCKED'];

function InlineMessage({ message, error = false }) {
  if (!message) return null;
  return (
    <p
      className={error ? 'text-sm text-destructive-foreground' : 'text-sm text-foreground'}
      role={error ? 'alert' : 'status'}
      aria-live="polite"
    >
      {message}
    </p>
  );
}

export function AdminUsersPage() {
  const auth = useAuthRuntime();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const search = (searchParams.get('q') ?? '').slice(0, 100);
  const rawPage = Number(searchParams.get('page') ?? '1');
  const page = Number.isInteger(rawPage) && rawPage >= 1 ? rawPage : 1;
  const rawStatus = searchParams.get('status') ?? '';
  const statusFilter = STATUS_OPTIONS.includes(rawStatus) ? rawStatus : '';
  const [selectedId, setSelectedId] = useState(null);
  const [lockTarget, setLockTarget] = useState(null);
  const [lockError, setLockError] = useState(null);
  const detailHeadingRef = useRef(null);
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const sessionScopeRef = useRef(auth.sessionScope);
  sessionScopeRef.current = auth.sessionScope;
  const [roles, setRoles] = useState([]);
  const [clusterAssignments, setClusterAssignments] = useState([]);
  const [manualClusterInput, setManualClusterInput] = useState(false);
  const [message, setMessage] = useState(null);
  const [isError, setIsError] = useState(false);
  const filters = {
    page,
    pageSize: 20,
    q: search.trim() || undefined,
    status: statusFilter || undefined,
    sort: 'createdAt',
    order: 'desc',
  };

  function updateFilters(patch) {
    const next = { q: search, status: statusFilter, page, ...patch };
    const params = new URLSearchParams();
    if (next.q) params.set('q', next.q.slice(0, 100));
    if (next.status) params.set('status', next.status);
    if (next.page > 1) params.set('page', String(next.page));
    setSearchParams(params);
  }

  const usersQuery = useQuery({
    queryKey: authQueryKeys.adminUsers(auth.sessionScope, filters),
    enabled: Boolean(auth.accessToken && auth.sessionScope),
    queryFn: ({ signal }) => authApi.listAdminUsers(filters, auth.accessToken, { signal }),
    placeholderData: (previous) => previous,
  });
  const detailQuery = useQuery({
    queryKey: authQueryKeys.adminUser(auth.sessionScope, selectedId),
    enabled: Boolean(selectedId && auth.accessToken && auth.sessionScope),
    queryFn: ({ signal }) => authApi.getAdminUser(selectedId, auth.accessToken, { signal }),
  });
  const clustersQuery = useQuery({
    queryKey: authQueryKeys.adminUserClusters(auth.sessionScope, selectedId),
    enabled: Boolean(selectedId && auth.accessToken && auth.sessionScope),
    queryFn: ({ signal }) => authApi.getAdminUserClusters(selectedId, auth.accessToken, { signal }),
  });

  const enableClusterDirectory =
    import.meta.env.MODE !== 'test' && Boolean(auth.accessToken && auth.sessionScope);
  const clusterDirectoryQuery = useQuery({
    queryKey: ['auth', auth.sessionScope, 'admin-cluster-directory'],
    enabled: enableClusterDirectory,
    staleTime: 5 * 60_000,
    queryFn: () => listAdminClusters({ page: 1, pageSize: 100 }, auth.accessToken),
  });
  const clusterOptions = useMemo(
    () =>
      (clusterDirectoryQuery.data?.data ?? []).map((item) => ({ id: item.id, name: item.name })),
    [clusterDirectoryQuery.data],
  );
  const useClusterDropdown = clusterOptions.length > 0 && !manualClusterInput;

  useEffect(() => {
    if (!detailQuery.data) return;
    setRoles(detailQuery.data.roles);
  }, [detailQuery.data]);
  useEffect(() => {
    if (clustersQuery.data) setClusterAssignments(clustersQuery.data.items ?? []);
  }, [clustersQuery.data]);

  function clearMessage() {
    setMessage(null);
    setIsError(false);
  }
  function fail(error) {
    setMessage(authErrorMessage(error));
    setIsError(true);
  }
  function invalidateUsers(sessionScope, targetUserId) {
    void queryClient.invalidateQueries({ queryKey: ['auth', sessionScope, 'admin-users'] });
    if (targetUserId) {
      void queryClient.invalidateQueries({
        queryKey: authQueryKeys.adminUser(sessionScope, targetUserId),
      });
      void queryClient.invalidateQueries({
        queryKey: authQueryKeys.adminUserClusters(sessionScope, targetUserId),
      });
    }
  }

  const statusMutation = useMutation({
    mutationFn: ({ targetUserId, status, accessToken }) =>
      authApi.updateAdminUserStatus(targetUserId, { status }, accessToken),
    onSuccess: (_data, variables) => {
      invalidateUsers(variables.sessionScope, variables.targetUserId);
      if (
        selectedIdRef.current !== variables.targetUserId ||
        sessionScopeRef.current !== variables.sessionScope
      )
        return;
      if (variables.status === 'LOCKED') setLockTarget(null);
      clearMessage();
      setMessage('Đã cập nhật trạng thái. Phiên của người dùng có thể đã bị thu hồi.');
    },
    onError: (error, variables) => {
      if (
        selectedIdRef.current !== variables.targetUserId ||
        sessionScopeRef.current !== variables.sessionScope
      )
        return;
      if (variables.status === 'LOCKED') setLockError(authErrorMessage(error));
      else fail(error);
    },
  });

  const lockDialogOpen =
    Boolean(lockTarget) &&
    lockTarget.id === selectedId &&
    lockTarget.sessionScope === auth.sessionScope;

  function confirmLock() {
    if (!lockDialogOpen || statusMutation.isPending || !auth.accessToken) return;
    setLockError(null);
    statusMutation.mutate({
      targetUserId: lockTarget.id,
      sessionScope: lockTarget.sessionScope,
      accessToken: auth.accessToken,
      status: 'LOCKED',
    });
  }

  const rolesMutation = useMutation({
    mutationFn: ({ targetUserId, body, accessToken }) =>
      authApi.updateAdminUserRoles(targetUserId, body, accessToken),
    onSuccess: (_data, variables) => {
      invalidateUsers(variables.sessionScope, variables.targetUserId);
      if (
        selectedIdRef.current !== variables.targetUserId ||
        sessionScopeRef.current !== variables.sessionScope
      )
        return;
      clearMessage();
      setMessage('Đã cập nhật vai trò. Phiên của người dùng đã được thu hồi theo contract.');
    },
    onError: (error, variables) => {
      if (
        selectedIdRef.current === variables.targetUserId &&
        sessionScopeRef.current === variables.sessionScope
      )
        fail(error);
    },
  });
  const clustersMutation = useMutation({
    mutationFn: ({ targetUserId, body, accessToken }) =>
      authApi.updateAdminUserClusters(targetUserId, body, accessToken),
    onSuccess: (_data, variables) => {
      invalidateUsers(variables.sessionScope, variables.targetUserId);
      if (
        selectedIdRef.current !== variables.targetUserId ||
        sessionScopeRef.current !== variables.sessionScope
      )
        return;
      clearMessage();
      setMessage(
        'Đã thay tập phân công cụm rạp. Phiên của người dùng đã được thu hồi theo contract.',
      );
    },
    onError: (error, variables) => {
      if (
        selectedIdRef.current === variables.targetUserId &&
        sessionScopeRef.current === variables.sessionScope
      )
        fail(error);
    },
  });

  const users = usersQuery.data?.data ?? [];
  const meta = usersQuery.data?.meta ?? {};
  const totalPages = Number.isInteger(meta.totalPages) && meta.totalPages > 0 ? meta.totalPages : 1;

  function submitRoles(event) {
    event.preventDefault();
    clearMessage();
    const parsed = adminUserRolesSchema.safeParse({ roles });
    if (!parsed.success) return fail({ message: 'Chọn ít nhất một vai trò hợp lệ.' });
    rolesMutation.mutate({
      targetUserId: selectedId,
      sessionScope: auth.sessionScope,
      accessToken: auth.accessToken,
      body: parsed.data,
    });
  }

  function submitClusters(event) {
    event.preventDefault();
    clearMessage();
    const parsed = clusterAssignmentsSchema.safeParse(clusterAssignments);
    if (!parsed.success)
      return fail({ message: parsed.error.issues[0]?.message ?? 'Phân công không hợp lệ.' });
    clustersMutation.mutate({
      targetUserId: selectedId,
      sessionScope: auth.sessionScope,
      accessToken: auth.accessToken,
      body: { assignments: parsed.data },
    });
  }

  return (
    <section className="grid gap-6">
      <header>
        <h1 className="text-2xl font-bold">Quản lý người dùng</h1>
        <p className="mt-2 text-muted-foreground">
          Quyền được kiểm tra lại ở Core API. Thao tác vai trò và phân công có thể thu hồi phiên
          hiện tại của người dùng.
        </p>
      </header>
      <div className="grid gap-4 rounded-card border border-border bg-surface p-4 sm:grid-cols-[minmax(12rem,1fr)_14rem_auto] sm:items-end">
        <Input
          id="admin-user-search"
          label="Tìm email hoặc tên"
          value={search}
          onChange={(event) => updateFilters({ q: event.target.value, page: 1 })}
          maxLength={100}
        />
        <Select
          id="admin-user-status"
          label="Trạng thái"
          value={statusFilter}
          onChange={(event) => updateFilters({ status: event.target.value, page: 1 })}
        >
          <option value="">Tất cả</option>
          {STATUS_OPTIONS.map((status) => (
            <option key={status}>{status}</option>
          ))}
        </Select>
        <Button
          type="button"
          variant="outline"
          onClick={() => usersQuery.refetch()}
          disabled={usersQuery.isFetching}
        >
          Làm mới
        </Button>
      </div>
      <InlineMessage message={message} error={isError} />
      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1.2fr)_minmax(20rem,0.8fr)]">
        <section
          className="min-w-0 rounded-card border border-border bg-surface p-4"
          aria-label="Danh sách người dùng"
        >
          <h2 className="mb-4 text-lg font-bold">Tài khoản</h2>
          {usersQuery.isLoading ? <LoadingState label="Đang tải người dùng…" /> : null}
          {usersQuery.isError ? (
            <ErrorState
              message={authErrorMessage(usersQuery.error)}
              onRetry={() => usersQuery.refetch()}
            />
          ) : null}
          {!usersQuery.isLoading && !usersQuery.isError && users.length === 0 ? (
            <EmptyState title="Không có người dùng" description="Thử đổi từ khóa hoặc bộ lọc." />
          ) : null}
          {users.length > 0 ? (
            <Table compact label="Danh sách người dùng">
              <TableHeader role="rowgroup">
                <TableRow role="row">
                  <TableHead role="columnheader">Người dùng</TableHead>
                  <TableHead role="columnheader">Trạng thái</TableHead>
                  <TableHead role="columnheader">Vai trò</TableHead>
                  <TableHead role="columnheader">Chi tiết</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody role="rowgroup">
                {users.map((user) => (
                  <TableRow role="row" key={user.id}>
                    <TableCell role="cell">
                      <span className="block font-semibold">{user.fullName}</span>
                      <span>{user.email}</span>
                    </TableCell>
                    <TableCell role="cell">{user.status}</TableCell>
                    <TableCell role="cell">{user.roles.join(', ')}</TableCell>
                    <TableCell role="cell">
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => {
                          if (selectedId !== user.id) setLockTarget(null);
                          setSelectedId(user.id);
                          clearMessage();
                        }}
                      >
                        Mở
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : null}
          <div className="mt-4">
            <Pagination
              page={meta.page ?? page}
              totalPages={totalPages}
              disabled={usersQuery.isFetching}
              onPageChange={(nextPage) => updateFilters({ page: nextPage })}
            />
          </div>
        </section>
        <section
          className="min-w-0 rounded-card border border-border bg-surface p-4"
          aria-label="Chi tiết người dùng"
        >
          <h2 ref={detailHeadingRef} tabIndex={-1} className="mb-4 text-lg font-bold">
            Chi tiết và quyền
          </h2>
          {!selectedId ? (
            <p className="text-muted-foreground">Chọn một người dùng để xem hoặc cập nhật quyền.</p>
          ) : null}
          {selectedId && detailQuery.isLoading ? <LoadingState label="Đang tải chi tiết…" /> : null}
          {selectedId && detailQuery.isError ? (
            <ErrorState
              message={authErrorMessage(detailQuery.error)}
              onRetry={() => detailQuery.refetch()}
            />
          ) : null}
          {detailQuery.data ? (
            <div className="grid min-w-0 gap-5">
              <dl className="grid gap-2 text-sm">
                <div>
                  <dt className="font-semibold">Email</dt>
                  <dd>{detailQuery.data.email}</dd>
                </div>
                <div>
                  <dt className="font-semibold">Tên</dt>
                  <dd>{detailQuery.data.fullName}</dd>
                </div>
                <div>
                  <dt className="font-semibold">Điện thoại</dt>
                  <dd>{detailQuery.data.phone || 'Chưa có'}</dd>
                </div>
                <div>
                  <dt className="font-semibold">Trạng thái</dt>
                  <dd>{detailQuery.data.status}</dd>
                </div>
              </dl>
              {detailQuery.data.status !== 'PENDING_VERIFICATION' ? (
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={statusMutation.isPending || detailQuery.data.status === 'ACTIVE'}
                    onClick={() =>
                      statusMutation.mutate({
                        targetUserId: selectedId,
                        sessionScope: auth.sessionScope,
                        accessToken: auth.accessToken,
                        status: 'ACTIVE',
                      })
                    }
                  >
                    Kích hoạt
                  </Button>
                  <Button
                    type="button"
                    variant="destructive"
                    disabled={statusMutation.isPending || detailQuery.data.status === 'LOCKED'}
                    onClick={() => {
                      clearMessage();
                      setLockError(null);
                      setLockTarget({
                        id: selectedId,
                        sessionScope: auth.sessionScope,
                        label: detailQuery.data.fullName || detailQuery.data.email,
                      });
                    }}
                  >
                    Khóa tài khoản
                  </Button>
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">
                  Tài khoản đang chờ xác thực email; API không cho phép kích hoạt từ màn hình này.
                </p>
              )}
              <form className="grid gap-3 border-t border-border pt-4" onSubmit={submitRoles}>
                <fieldset className="grid gap-2">
                  <legend className="font-semibold">Vai trò</legend>
                  {ROLE_OPTIONS.map((role) => (
                    <Checkbox
                      key={role}
                      id={`admin-role-${role}`}
                      label={role}
                      checked={roles.includes(role)}
                      onChange={(event) =>
                        setRoles((current) =>
                          event.target.checked
                            ? [...current, role]
                            : current.filter((item) => item !== role),
                        )
                      }
                    />
                  ))}
                </fieldset>
                <Button type="submit" disabled={rolesMutation.isPending}>
                  {rolesMutation.isPending ? 'Đang lưu…' : 'Lưu vai trò'}
                </Button>
              </form>
              <form
                className="grid min-w-0 gap-3 border-t border-border pt-4"
                onSubmit={submitClusters}
              >
                <h3 className="font-semibold">Phân công cụm rạp</h3>
                <div className="grid min-w-0 gap-3">
                  {clusterAssignments.map((assignment, index) => (
                    <fieldset
                      key={`${assignment.clusterId || 'new'}-${index}`}
                      className="grid min-w-0 w-full gap-3 rounded-control border border-border p-3"
                    >
                      <legend className="px-1 text-sm font-semibold">Phân công {index + 1}</legend>
                      <div className="min-w-0">
                        {useClusterDropdown ? (
                          <Select
                            id={`cluster-id-${index}`}
                            label="Cụm rạp"
                            value={assignment.clusterId}
                            aria-describedby="cluster-assignment-help"
                            onChange={(event) =>
                              setClusterAssignments((current) =>
                                current.map((item, itemIndex) =>
                                  itemIndex === index
                                    ? { ...item, clusterId: event.target.value }
                                    : item,
                                ),
                              )
                            }
                          >
                            <option value="">Chọn cụm rạp…</option>
                            {clusterOptions.map((cluster) => (
                              <option key={cluster.id} value={cluster.id}>
                                {cluster.name}
                              </option>
                            ))}
                            {assignment.clusterId &&
                              !clusterOptions.some((c) => c.id === assignment.clusterId) && (
                                <option value={assignment.clusterId}>
                                  Cụm rạp ({assignment.clusterId.slice(0, 8)}…)
                                </option>
                              )}
                          </Select>
                        ) : (
                          <Input
                            id={`cluster-id-${index}`}
                            label="Mã cụm rạp (UUID)"
                            value={assignment.clusterId}
                            aria-describedby="cluster-assignment-help"
                            onChange={(event) =>
                              setClusterAssignments((current) =>
                                current.map((item, itemIndex) =>
                                  itemIndex === index
                                    ? { ...item, clusterId: event.target.value }
                                    : item,
                                ),
                              )
                            }
                            autoComplete="off"
                            spellCheck="false"
                          />
                        )}
                      </div>
                      <div className="flex flex-wrap items-end justify-between gap-3">
                        <div className="min-w-[9.5rem] flex-1">
                          <Select
                            id={`cluster-role-${index}`}
                            label="Vai trò tại cụm"
                            value={assignment.assignmentRole}
                            onChange={(event) =>
                              setClusterAssignments((current) =>
                                current.map((item, itemIndex) =>
                                  itemIndex === index
                                    ? { ...item, assignmentRole: event.target.value }
                                    : item,
                                ),
                              )
                            }
                          >
                            <option value="staff">Nhân viên</option>
                            <option value="manager">Quản lý</option>
                          </Select>
                        </div>
                        <div className="shrink-0 whitespace-nowrap">
                          <Checkbox
                            label="Đang hoạt động"
                            checked={assignment.active}
                            onChange={(event) =>
                              setClusterAssignments((current) =>
                                current.map((item, itemIndex) =>
                                  itemIndex === index
                                    ? { ...item, active: event.target.checked }
                                    : item,
                                ),
                              )
                            }
                          />
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          className="shrink-0"
                          onClick={() =>
                            setClusterAssignments((current) =>
                              current.filter((_, itemIndex) => itemIndex !== index),
                            )
                          }
                        >
                          Gỡ
                        </Button>
                      </div>
                    </fieldset>
                  ))}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() =>
                      setClusterAssignments((current) => [
                        ...current,
                        { clusterId: '', assignmentRole: 'staff', active: true },
                      ])
                    }
                  >
                    Thêm cụm rạp
                  </Button>
                  {clusterOptions.length > 0 && (
                    <button
                      type="button"
                      className="text-xs font-semibold text-primary hover:underline"
                      onClick={() => setManualClusterInput((prev) => !prev)}
                    >
                      {manualClusterInput ? 'Chọn từ danh sách cụm rạp' : 'Nhập mã UUID thủ công'}
                    </button>
                  )}
                </div>
                <p id="cluster-assignment-help" className="text-sm text-muted-foreground">
                  {useClusterDropdown
                    ? 'Chọn cụm rạp trực tiếp từ danh mục hệ thống (hoặc chuyển sang nhập UUID thủ công nếu cần).'
                    : 'Nhập UUID từ danh mục cụm rạp đã được cung cấp. Form này không tạo cụm rạp mới.'}
                </p>
                <Button
                  type="submit"
                  variant="outline"
                  disabled={clustersMutation.isPending || clustersQuery.isLoading}
                >
                  {clustersMutation.isPending ? 'Đang lưu…' : 'Thay tập phân công'}
                </Button>
              </form>
            </div>
          ) : null}
        </section>
      </div>
      <ConfirmDialog
        open={lockDialogOpen}
        title="Khóa tài khoản?"
        description={
          <>
            Tài khoản <strong>{lockTarget?.label}</strong> sẽ không thể đăng nhập. Các phiên hiện
            tại có thể bị thu hồi.
            {lockError && (
              <span className="mt-2 block text-sm text-destructive-foreground" role="alert">
                {lockError}
              </span>
            )}
          </>
        }
        confirmLabel="Khóa tài khoản"
        loading={statusMutation.isPending}
        onClose={() => setLockTarget(null)}
        onConfirm={confirmLock}
        returnFocusRef={detailHeadingRef}
      />
    </section>
  );
}
