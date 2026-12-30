import { useState } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Dialog } from '../../components/ui/overlay.jsx';
import { Button } from '../../components/ui/button.jsx';
import { Input } from '../../components/ui/fields.jsx';
import { formatVietnamTime, formatVnd } from '../../lib/format.js';
import { reviewRefund, adminBookingsQueryKeys } from './admin-bookings.api.js';

export function RefundReview({ booking, accessToken, sessionId, refresh }) {
  const [action, setAction] = useState(null);
  const query = useQuery({
    queryKey: [...adminBookingsQueryKeys.all, 'review', sessionId, booking.id],
    queryFn: ({ signal }) => reviewRefund(booking.id, accessToken, null, signal),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: !action,
  });
  const data = query.data;
  const simulated = data?.method === 'MANUAL_SIMULATED';
  const approve = action === 'APPROVE';
  const needsProof = approve ? !simulated : data?.sentToProvider;
  const mutation = useMutation({
    mutationFn: (body) => reviewRefund(booking.id, accessToken, body),
    retry: false,
    onSuccess: () => {
      setAction(null);
      refresh();
    },
    onError: (error) => {
      if (error.status === 409 || error.status === 503) {
        setAction(null);
        refresh();
      }
    },
  });
  const schema = z.object({
    note: z.string().trim().min(1, 'Hãy nhập lý do xử lý').max(500),
    ...(needsProof && {
      evidence: approve
        ? z.string().regex(/^[0-9]{1,15}$/, 'Nhập mã hoàn tiền gồm 1–15 chữ số')
        : z.string().trim().min(1, 'Cần mã chứng từ xác minh chưa hoàn').max(120),
    }),
    ...(approve &&
      !simulated && {
        time: z
          .string()
          .refine(
            (v) => Date.parse(v + ':00+07:00') <= Date.now(),
            'Chọn thời điểm hoàn tiền hợp lệ',
          ),
      }),
    ...(approve &&
      simulated && {
        acknowledgeSimulation: z.boolean().refine((v) => v, 'Cần xác nhận mô phỏng'),
      }),
  });
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm({ resolver: zodResolver(schema), shouldUnregister: true });
  function open(next) {
    mutation.reset();
    reset();
    setAction(next);
  }
  function submit({ time, ...values }) {
    if (!mutation.isPending)
      mutation.mutate({
        ...values,
        decision: action,
        attempt: data.attempt,
        ...(time && { refundedAt: new Date(time + ':00+07:00').toISOString() }),
      });
  }
  if (query.isPending) return <p role="status">Đang tải đối soát…</p>;
  if (query.isError)
    return (
      <div role="alert">
        Chưa thể đối soát đơn này.{' '}
        <Button variant="outline" onClick={() => query.refetch()}>
          Tải lại
        </Button>
      </div>
    );
  const label = simulated ? 'Xác nhận hoàn mô phỏng' : 'Xác nhận đã hoàn tiền';
  const error = mutation.isError && (
    <p role="alert" className="text-destructive">
      {mutation.error.status === 422
        ? 'Kiểm tra mã chứng từ và thời điểm hoàn.'
        : 'Chưa xác nhận được kết quả. Hãy tải lại trạng thái trước khi xử lý tiếp.'}
    </p>
  );
  return (
    <section className="min-w-0 space-y-3 rounded-xl border border-border p-4">
      <h3 className="font-bold">Đối soát hoàn tiền VNPAY Sandbox</h3>
      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        {[
          ['Mã đặt vé', booking.bookingCode],
          ['Giao dịch gốc', data.originalReference || 'Chưa có'],
          ['Số tiền hoàn', formatVnd(data.amountVnd)],
          ['Thời gian yêu cầu', formatVietnamTime(data.requestedAt)],
        ].map(([name, value]) => (
          <div key={name}>
            <dt className="text-muted-foreground">{name}</dt>
            <dd className="font-semibold break-all">{value}</dd>
          </div>
        ))}
      </dl>
      {!action && error}
      {data.status !== 'PENDING' ? (
        <Button
          loading={mutation.isPending}
          onClick={() => mutation.mutate({ decision: 'SYNC', attempt: data.attempt })}
        >
          Đồng bộ kết quả {data.status === 'REFUNDED' ? 'đã hoàn' : 'bị từ chối'}
        </Button>
      ) : !data.enabled ? (
        <p>Máy chủ chưa bật đối soát.</p>
      ) : (
        <>
          {data.sentToProvider && (
            <p className="text-warning-foreground">
              Chưa xác định kết quả hoàn tiền từ VNPAY. Kiểm tra chứng từ trước khi xử lý.
            </p>
          )}
          {simulated && (
            <p className="text-warning-foreground">
              Chỉ mô phỏng trong Cinebook. Không chuyển tiền thực tế.
            </p>
          )}
          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:justify-end">
            <Button variant="outline" onClick={() => open('REJECT')}>
              Từ chối
            </Button>
            <Button variant="primary" onClick={() => open('APPROVE')}>
              {label}
            </Button>
          </div>
          <Dialog
            formPanel
            open={Boolean(action)}
            title={approve ? label : 'Từ chối yêu cầu hoàn tiền'}
            busy={mutation.isPending}
            onClose={() => {
              if (!mutation.isPending) setAction(null);
            }}
          >
            <form onSubmit={handleSubmit(submit)} className="space-y-4">
              <p>
                {booking.bookingCode} · {formatVnd(data.amountVnd)}
              </p>
              <p>
                {approve
                  ? 'Vé sẽ bị hủy, mã QR mất hiệu lực và ghế được mở lại.'
                  : 'Chỉ từ chối khi chắc chắn chưa hoàn tiền. Vé sẽ được sử dụng lại nếu còn hiệu lực.'}
              </p>
              {needsProof && (
                <Input
                  label={approve ? 'Mã hoàn tiền VNPAY' : 'Mã chứng từ xác minh chưa hoàn'}
                  {...register('evidence')}
                  error={errors.evidence?.message}
                />
              )}
              {approve && !simulated && (
                <Input
                  type="datetime-local"
                  label="Thời điểm hoàn (giờ Việt Nam)"
                  {...register('time')}
                  error={errors.time?.message}
                />
              )}
              <Input
                label={approve ? 'Ghi chú đối soát' : 'Lý do từ chối'}
                {...register('note')}
                maxLength={500}
                error={errors.note?.message}
              />
              {approve && simulated && (
                <>
                  <label className="flex gap-3">
                    <input type="checkbox" {...register('acknowledgeSimulation')} />
                    Tôi xác nhận chỉ mô phỏng trên Sandbox, không chuyển tiền thực tế.
                  </label>
                  {errors.acknowledgeSimulation && (
                    <p role="alert">{errors.acknowledgeSimulation.message}</p>
                  )}
                </>
              )}
              {error}
              <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
                <Button
                  type="button"
                  variant="outline"
                  disabled={mutation.isPending}
                  onClick={() => setAction(null)}
                >
                  Quay lại
                </Button>
                <Button type="submit" loading={mutation.isPending}>
                  {approve ? label : 'Xác nhận từ chối'}
                </Button>
              </div>
            </form>
          </Dialog>
        </>
      )}
    </section>
  );
}
