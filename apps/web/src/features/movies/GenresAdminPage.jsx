import { useEffect, useId, useRef, useState } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';
import { Button } from '../../components/ui/button.jsx';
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
  const nameId = useId();
  const slugId = useId();
  const queryClient = useQueryClient();
  const mountedRef = useRef(true);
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
    register,
    handleSubmit,
    reset,
    setValue,
    getValues,
    formState: { errors },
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
      setEditingGenre(null);
      reset({ name: '', slug: '' });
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

  function startEdit(genre) {
    if (!hasAuthContext) return;
    setEditingGenre(genre);
    setFeedback(null);
    setConfirmDeleteId(null);
    reset({ name: genre.name, slug: genre.slug });
  }

  function cancelEdit() {
    setEditingGenre(null);
    setFeedback(null);
    reset({ name: '', slug: '' });
  }

  const genres = hasAuthContext ? (genresQuery.data?.data ?? []) : [];

  return (
    <section aria-labelledby="genres-admin-heading" className="space-y-6">
      <header className="space-y-1">
        <h1 id="genres-admin-heading" className="text-2xl font-bold text-foreground">
          Quản lý thể loại phim
        </h1>
        <p className="text-sm text-muted">
          Tạo, cập nhật hoặc xóa thể loại chưa gắn phim. Dữ liệu danh mục áp dụng cho toàn hệ thống.
        </p>
      </header>

      {!hasAuthContext ? (
        <div
          role="alert"
          className="rounded-lg border border-border bg-surface p-4 text-sm text-foreground"
        >
          <p className="font-semibold">Phiên quản trị chưa sẵn sàng</p>
          <p className="mt-1 text-muted">
            Cần ngữ cảnh xác thực hợp lệ (access token và session scope từ hệ thống Auth UI.5) để
            truy cập và thực hiện thao tác quản lý thể loại.
          </p>
        </div>
      ) : (
        <>
          {feedback && (
            <div
              role={feedback.type === 'error' ? 'alert' : 'status'}
              className={`rounded-lg border p-3 text-sm font-medium ${
                feedback.type === 'error'
                  ? 'border-destructive bg-surface text-destructive'
                  : 'border-border bg-surface text-primary'
              }`}
            >
              {feedback.message}
            </div>
          )}

          <form
            onSubmit={handleSubmit((values) => {
              if (!hasAuthContext) return;
              setFeedback(null);
              saveMutation.mutate({
                values,
                genreId: editingGenre?.id ?? null,
                token: accessToken,
                scope: cacheScope,
              });
            })}
            noValidate
            className="space-y-4 rounded-lg border border-border bg-surface p-4"
          >
            <h2 className="text-base font-semibold text-foreground">
              {editingGenre ? `Chỉnh sửa thể loại: ${editingGenre.name}` : 'Thêm thể loại mới'}
            </h2>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor={nameId} className="mb-1 block text-sm font-medium">
                  Tên thể loại
                </label>
                <input
                  id={nameId}
                  type="text"
                  aria-invalid={Boolean(errors.name)}
                  aria-describedby={errors.name ? `${nameId}-err` : undefined}
                  {...register('name', {
                    onBlur: () => {
                      if (!editingGenre && !getValues('slug')) {
                        setValue('slug', slugifyVietnamese(getValues('name')), {
                          shouldValidate: true,
                        });
                      }
                    },
                  })}
                  className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground"
                />
                {errors.name && (
                  <p id={`${nameId}-err`} className="mt-1 text-xs text-destructive">
                    {errors.name.message}
                  </p>
                )}
              </div>

              <div>
                <label htmlFor={slugId} className="mb-1 block text-sm font-medium">
                  Slug
                </label>
                <input
                  id={slugId}
                  type="text"
                  aria-invalid={Boolean(errors.slug)}
                  aria-describedby={errors.slug ? `${slugId}-err` : undefined}
                  {...register('slug')}
                  className="min-h-10 w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground"
                />
                {errors.slug && (
                  <p id={`${slugId}-err`} className="mt-1 text-xs text-destructive">
                    {errors.slug.message}
                  </p>
                )}
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={saveMutation.isPending || !hasAuthContext}>
                {saveMutation.isPending
                  ? 'Đang lưu…'
                  : editingGenre
                    ? 'Lưu thay đổi'
                    : 'Tạo thể loại'}
              </Button>
              {editingGenre && (
                <Button type="button" variant="outline" onClick={cancelEdit}>
                  Hủy chỉnh sửa
                </Button>
              )}
            </div>
          </form>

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
            <div
              role="region"
              aria-label="Bảng danh sách thể loại"
              tabIndex={0}
              className="overflow-x-auto rounded-lg border border-border bg-surface"
            >
              <table className="w-full min-w-[520px] border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-border bg-background text-xs uppercase text-muted">
                    <th scope="col" className="px-4 py-3 font-semibold">
                      Tên thể loại
                    </th>
                    <th scope="col" className="px-4 py-3 font-semibold">
                      Slug
                    </th>
                    <th scope="col" className="px-4 py-3 font-semibold">
                      Thao tác
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {genres.map((genre) => (
                    <tr key={genre.id} className="border-b border-border last:border-b-0">
                      <td className="px-4 py-3 font-medium text-foreground">{genre.name}</td>
                      <td className="px-4 py-3 font-mono text-xs text-muted">{genre.slug}</td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <Button type="button" variant="outline" onClick={() => startEdit(genre)}>
                            Sửa
                          </Button>
                          {confirmDeleteId === genre.id ? (
                            <>
                              <Button
                                type="button"
                                disabled={deleteMutation.isPending || !hasAuthContext}
                                onClick={() => {
                                  if (!hasAuthContext) return;
                                  deleteMutation.mutate({
                                    genreId: genre.id,
                                    token: accessToken,
                                    scope: cacheScope,
                                  });
                                }}
                              >
                                Xác nhận xóa
                              </Button>
                              <Button
                                type="button"
                                variant="outline"
                                onClick={() => setConfirmDeleteId(null)}
                              >
                                Hủy
                              </Button>
                            </>
                          ) : (
                            <Button
                              type="button"
                              variant="outline"
                              onClick={() => {
                                if (!hasAuthContext) return;
                                setConfirmDeleteId(genre.id);
                              }}
                            >
                              Xóa
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}
