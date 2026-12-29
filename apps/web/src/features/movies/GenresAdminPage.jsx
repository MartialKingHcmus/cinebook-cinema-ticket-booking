import { useEffect, useRef, useState } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { RowActions } from '../../components/ui/row-actions.jsx';
import { Button } from '../../components/ui/button.jsx';
import { ConfirmDialog } from '../../components/ui/confirm-dialog.jsx';
import { Input } from '../../components/ui/fields.jsx';
import { Dialog } from '../../components/ui/overlay.jsx';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table.jsx';
import {
  createAdminGenre,
  deleteAdminGenre,
  fetchGenres,
  hasValidCatalogAuthContext,
  movieQueryKeys,
  normalizeCatalogCacheScope,
  patchAdminGenre,
} from './movies.api.js';

const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const genreFormSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'Tên thể loại là bắt buộc.')
    .max(100, 'Tên thể loại tối đa 100 ký tự.'),
  slug: z
    .string()
    .trim()
    .min(1, 'Slug thể loại là bắt buộc.')
    .max(100, 'Slug tối đa 100 ký tự.')
    .regex(SLUG_REGEX, 'Slug chỉ gồm chữ thường a-z, số 0-9 và dấu gạch nối.'),
});

function slugifyVietnamese(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function mapGenreErrorMessage(error, fallback) {
  switch (error?.code) {
    case 'SLUG_CONFLICT':
      return 'Slug thể loại đã tồn tại.';
    case 'GENRE_NAME_CONFLICT':
      return 'Tên thể loại đã tồn tại.';
    case 'GENRE_IN_USE':
      return 'Không thể xóa thể loại đang được gán cho phim.';
    case 'RESOURCE_NOT_FOUND':
      return 'Không tìm thấy thể loại.';
    default:
      return error?.message || fallback;
  }
}

export function GenresAdminPage({ accessToken, cacheScope } = {}) {
  const hasAuthContext = hasValidCatalogAuthContext(accessToken, cacheScope);
  const sessionKey = hasAuthContext ? normalizeCatalogCacheScope(cacheScope) : 'unauthenticated';

  return (
    <GenresAdminPageContent
      key={sessionKey}
      accessToken={hasAuthContext ? accessToken : undefined}
      cacheScope={hasAuthContext ? cacheScope : undefined}
      hasAuthContext={hasAuthContext}
    />
  );
}

function GenresAdminPageContent({ accessToken, cacheScope, hasAuthContext }) {
  const queryClient = useQueryClient();
  const mountedRef = useRef(true);
  const headingRef = useRef(null);
  const addGenreRef = useRef(null);
  const [creatingGenre, setCreatingGenre] = useState(false);
  const [editingGenre, setEditingGenre] = useState(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [feedback, setFeedback] = useState(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const {
    register: registerCreate,
    handleSubmit: handleCreateSubmit,
    reset: resetCreate,
    setValue: setCreateValue,
    getValues: getCreateValues,
    formState: { errors: createErrors },
  } = useForm({
    resolver: zodResolver(genreFormSchema),
    defaultValues: { name: '', slug: '' },
  });

  const {
    register: registerEdit,
    handleSubmit: handleEditSubmit,
    reset: resetEdit,
    formState: { errors: editErrors },
  } = useForm({
    resolver: zodResolver(genreFormSchema),
    defaultValues: { name: '', slug: '' },
  });

  const genresQuery = useQuery({
    queryKey: movieQueryKeys.genres({ page: 1, pageSize: 100 }),
    queryFn: () => fetchGenres({ page: 1, pageSize: 100 }),
    enabled: hasAuthContext,
  });

  const saveMutation = useMutation({
    mutationFn: ({ values, genreId, token, scope }) => {
      if (!hasValidCatalogAuthContext(token, scope)) {
        throw new Error('Phiên quản trị không hợp lệ hoặc chưa sẵn sàng.');
      }
      return genreId ? patchAdminGenre(genreId, values, token) : createAdminGenre(values, token);
    },
    onSuccess: (_data, variables) => {
      if (!mountedRef.current) return;
      setFeedback({
        type: 'success',
        message: variables.genreId ? 'Đã cập nhật thể loại.' : 'Đã tạo thể loại mới.',
      });
      if (variables.genreId) {
        setEditingGenre(null);
        resetEdit({ name: '', slug: '' });
      } else {
        setCreatingGenre(false);
        resetCreate({ name: '', slug: '' });
      }
      queryClient.invalidateQueries({ queryKey: ['tv3', 'genres'] });
    },
    onError: (error) => {
      if (!mountedRef.current) return;
      setFeedback({
        type: 'error',
        message: mapGenreErrorMessage(error, 'Không thể lưu thể loại.'),
      });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: ({ genreId, token, scope }) => {
      if (!hasValidCatalogAuthContext(token, scope)) {
        throw new Error('Phiên quản trị không hợp lệ hoặc chưa sẵn sàng.');
      }
      return deleteAdminGenre(genreId, token);
    },
    onSuccess: () => {
      if (!mountedRef.current) return;
      setFeedback({ type: 'success', message: 'Đã xóa thể loại.' });
      setConfirmDeleteId(null);
      queryClient.invalidateQueries({ queryKey: ['tv3', 'genres'] });
    },
    onError: (error) => {
      if (!mountedRef.current) return;
      setFeedback({
        type: 'error',
        message: mapGenreErrorMessage(error, 'Không thể xóa thể loại.'),
      });
      setConfirmDeleteId(null);
    },
  });

  function closeCreate() {
    setCreatingGenre(false);
    setFeedback(null);
    resetCreate({ name: '', slug: '' });
  }

  function startEdit(genre) {
    if (!hasAuthContext) return;
    setEditingGenre(genre);
    setFeedback(null);
    setConfirmDeleteId(null);
    resetEdit({ name: genre.name, slug: genre.slug });
  }

  function cancelEdit() {
    setEditingGenre(null);
    setFeedback(null);
    resetEdit({ name: '', slug: '' });
  }

  const genres = hasAuthContext ? (genresQuery.data?.data ?? []) : [];
  const confirmDeleteGenre = confirmDeleteId
    ? (genres.find((g) => g.id === confirmDeleteId) ?? null)
    : null;

  return (
    <section aria-labelledby="genres-admin-heading" className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-56 space-y-1">
          <h1
            ref={headingRef}
            tabIndex={-1}
            id="genres-admin-heading"
            className="text-heading-md font-bold text-foreground"
          >
            Quản lý thể loại phim
          </h1>
          <p className="text-small text-muted-foreground">
            Tạo, cập nhật hoặc xóa thể loại chưa gắn phim. Dữ liệu danh mục áp dụng cho toàn hệ
            thống.
          </p>
        </div>
        {hasAuthContext && (
          <Button
            ref={addGenreRef}
            type="button"
            onClick={() => {
              setFeedback(null);
              setCreatingGenre(true);
            }}
          >
            Thêm thể loại
          </Button>
        )}
      </header>

      {!hasAuthContext ? (
        <div
          role="alert"
          className="rounded-control border border-border bg-surface p-4 text-sm text-foreground"
        >
          <p className="font-semibold">Phiên quản trị chưa sẵn sàng</p>
          <p className="mt-1 text-muted-foreground">
            Cần ngữ cảnh xác thực hợp lệ (access token và session scope từ hệ thống Auth UI.5) để
            truy cập và thực hiện thao tác quản lý thể loại.
          </p>
        </div>
      ) : (
        <>
          {feedback && !(creatingGenre && feedback.type === 'error') && (
            <div
              role={feedback.type === 'error' ? 'alert' : 'status'}
              className={`rounded-control border p-3 text-sm font-medium ${
                feedback.type === 'error'
                  ? 'border-destructive bg-surface text-destructive'
                  : 'border-success-foreground bg-surface text-success-foreground'
              }`}
            >
              {feedback.message}
            </div>
          )}

          {creatingGenre && (
            <Dialog
              open
              title="Thêm thể loại mới"
              returnFocusRef={addGenreRef}
              busy={saveMutation.isPending}
              onClose={closeCreate}
            >
              <form
                onSubmit={handleCreateSubmit((values) => {
                  if (!hasAuthContext) return;
                  setFeedback(null);
                  saveMutation.mutate({
                    values,
                    genreId: null,
                    token: accessToken,
                    scope: cacheScope,
                  });
                })}
                noValidate
                className="space-y-4"
              >
                {feedback?.type === 'error' && (
                  <p role="alert" className="text-sm text-destructive">
                    {feedback.message}
                  </p>
                )}

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <Input
                    label="Tên thể loại"
                    type="text"
                    error={createErrors.name?.message}
                    {...registerCreate('name', {
                      onBlur: () => {
                        if (!getCreateValues('slug')) {
                          setCreateValue('slug', slugifyVietnamese(getCreateValues('name')), {
                            shouldValidate: true,
                          });
                        }
                      },
                    })}
                  />

                  <Input
                    label="Slug"
                    type="text"
                    error={createErrors.slug?.message}
                    {...registerCreate('slug')}
                  />
                </div>

                <div className="flex flex-wrap justify-end gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={closeCreate}
                    disabled={saveMutation.isPending}
                  >
                    Hủy
                  </Button>
                  <Button type="submit" disabled={saveMutation.isPending || !hasAuthContext}>
                    {saveMutation.isPending ? 'Đang lưu…' : 'Tạo thể loại'}
                  </Button>
                </div>
              </form>
            </Dialog>
          )}

          {genresQuery.isPending && <LoadingState label="Đang tải danh sách thể loại…" />}
          {genresQuery.isError && (
            <ErrorState
              message={genresQuery.error?.message || 'Không thể tải danh sách thể loại.'}
              onRetry={() => genresQuery.refetch()}
            />
          )}
          {!genresQuery.isPending && !genresQuery.isError && genres.length === 0 && (
            <EmptyState
              title="Chưa có thể loại nào"
              description="Hãy thêm thể loại đầu tiên ở trên."
            />
          )}
          {!genresQuery.isPending && !genresQuery.isError && genres.length > 0 && (
            <div className="rounded-control border border-border bg-surface">
              <Table compact label="Bảng danh sách thể loại" className="cine-catalog-rows">
                <TableHeader role="rowgroup">
                  <TableRow
                    role="row"
                    className="bg-background text-metadata uppercase text-muted-foreground"
                  >
                    <TableHead role="columnheader">Tên thể loại</TableHead>
                    <TableHead role="columnheader">Slug</TableHead>
                    <TableHead role="columnheader">Thao tác</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody role="rowgroup">
                  {genres.map((genre) => (
                    <TableRow role="row" key={genre.id}>
                      <TableCell role="cell" className="font-medium text-foreground">
                        {genre.name}
                      </TableCell>
                      <TableCell
                        role="cell"
                        className="cine-compact-full font-mono text-metadata text-muted-foreground"
                      >
                        {genre.slug}
                      </TableCell>
                      <TableCell role="cell">
                        <RowActions label={genre.name}>
                          <Button type="button" variant="outline" onClick={() => startEdit(genre)}>
                            Sửa
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            className="text-destructive hover:text-destructive"
                            onClick={() => {
                              if (!hasAuthContext) return;
                              setConfirmDeleteId(genre.id);
                            }}
                          >
                            Xóa
                          </Button>
                        </RowActions>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}

          {editingGenre && (
            <Dialog
              open
              title={`Chỉnh sửa thể loại: ${editingGenre.name}`}
              returnFocusRef={headingRef}
              busy={saveMutation.isPending}
              onClose={cancelEdit}
            >
              <form
                onSubmit={handleEditSubmit((values) => {
                  if (!hasAuthContext || !editingGenre) return;
                  setFeedback(null);
                  saveMutation.mutate({
                    values,
                    genreId: editingGenre.id,
                    token: accessToken,
                    scope: cacheScope,
                  });
                })}
                noValidate
                className="space-y-4"
              >
                <Input
                  label="Tên thể loại"
                  type="text"
                  error={editErrors.name?.message}
                  {...registerEdit('name')}
                />

                <Input
                  label="Slug"
                  type="text"
                  error={editErrors.slug?.message}
                  {...registerEdit('slug')}
                />

                <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-4">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={saveMutation.isPending}
                    onClick={cancelEdit}
                  >
                    Hủy chỉnh sửa
                  </Button>
                  <Button type="submit" disabled={saveMutation.isPending || !hasAuthContext}>
                    {saveMutation.isPending ? 'Đang lưu…' : 'Lưu thay đổi'}
                  </Button>
                </div>
              </form>
            </Dialog>
          )}

          {confirmDeleteGenre && (
            <ConfirmDialog
              open
              title="Xác nhận xóa thể loại"
              description={`Bạn có chắc muốn xóa thể loại "${confirmDeleteGenre.name}"? Thao tác này không thể hoàn tác nếu thể loại chưa gắn phim.`}
              confirmLabel="Xác nhận xóa"
              loading={deleteMutation.isPending}
              disabled={!hasAuthContext}
              returnFocusRef={headingRef}
              onClose={() => setConfirmDeleteId(null)}
              onConfirm={() => {
                if (!hasAuthContext) return;
                deleteMutation.mutate({
                  genreId: confirmDeleteGenre.id,
                  token: accessToken,
                  scope: cacheScope,
                });
              }}
            />
          )}
        </>
      )}
    </section>
  );
}
