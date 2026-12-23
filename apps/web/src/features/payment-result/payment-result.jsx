import { useSearchParams, Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, Clock3, CircleAlert, RefreshCw } from 'lucide-react';
import { z } from 'zod';
import { apiRequest } from '../../lib/api-client.js';
import { formatVnd, formatVietnamTime } from '../../lib/format.js';
import { Button } from '../../components/ui/button.jsx';
import { ErrorState, LoadingState, EmptyState } from '../../components/async-state.jsx';

const codeSchema = z.string().regex(/^CBK[A-Z0-9]{1,13}$/);
const bookingSchema = z.object({
  bookingCode: codeSchema,
  status: z.enum(['PENDING_PAYMENT', 'CONFIRMED', 'PAYMENT_FAILED', 'EXPIRED', 'CANCELLED']),
  refundStatus: z.enum(['NONE', 'PENDING', 'FAILED', 'SUCCEEDED', 'MANUAL_REVIEW']),
  totalVnd: z.int().nonnegative(),
  seats: z.array(z.object({ seatCode: z.string() })),
  showtime: z.object({
    movieTitle: z.string(),
    cinemaName: z.string(),
    roomName: z.string(),
    startAt: z.iso.datetime(),
  }),
});
const states = {
  PENDING_PAYMENT: [Clock3, 'Đang chờ thanh toán', 'Hệ thống sẽ kiểm tra lại trong ít phút.'],
  CONFIRMED: [
    CheckCircle2,
    'Đặt vé thành công',
    'Bạn có thể dùng mã đặt chỗ bên dưới để tra cứu vé.',
  ],
  PAYMENT_FAILED: [CircleAlert, 'Thanh toán chưa thành công', 'Đơn này chưa được cấp vé.'],
  EXPIRED: [Clock3, 'Đã hết thời gian giữ ghế', 'Ghế không còn được giữ cho đơn này.'],
  CANCELLED: [CircleAlert, 'Đơn đã hủy', 'Vé của đơn này không còn hiệu lực.'],
};
const refunds = {
  PENDING: 'Đang xử lý hoàn tiền',
  MANUAL_REVIEW: 'Khoản hoàn đang được đối soát',
  FAILED: 'Hoàn tiền chưa thành công',
  SUCCEEDED: 'Đã hoàn tiền',
};

async function readBooking(code, signal) {
  const response = await apiRequest('/bookings/' + code, { signal, cache: 'no-store' });
  const booking = bookingSchema.parse(response?.data);
  if (booking.bookingCode !== code) throw new Error('Mã đặt chỗ không khớp');
  return booking;
}
export function PaymentResult() {
  const [params] = useSearchParams();
  const code = codeSchema.safeParse(params.get('bookingCode')).data;
  const query = useQuery({
    queryKey: ['payment-result', code],
    enabled: Boolean(code),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    queryFn: ({ signal }) => readBooking(code, signal),
    refetchInterval: ({ state }) =>
      state.status === 'success' &&
      state.dataUpdateCount < 12 &&
      (state.data?.status === 'PENDING_PAYMENT' || state.data?.refundStatus === 'PENDING')
        ? 5000
        : false,
  });
  if (!code)
    return (
      <EmptyState title="Thiếu mã đặt chỗ hợp lệ" description="Mở lại đường dẫn từ trang đặt vé." />
    );
  if (query.isPending) return <LoadingState label="Đang kiểm tra đơn vé…" />;
  if (query.isError)
    return (
      <ErrorState
        message={
          query.error.status === 404
            ? 'Không tìm thấy đơn vé.'
            : query.error.status === 429
              ? 'Bạn đã kiểm tra quá nhiều lần. Vui lòng chờ trước khi thử lại.'
              : 'Chưa thể kiểm tra kết quả thanh toán.'
        }
        onRetry={() => query.refetch()}
      />
    );
  const { bookingCode, status, refundStatus, showtime, seats, totalVnd } = query.data;
  const [Icon, title, hint] = states[status];
  return (
    <section
      aria-labelledby="payment-title"
      className="mx-auto max-w-xl overflow-hidden rounded-2xl border border-border bg-surface shadow-sm"
    >
      <div className="space-y-3 p-5 sm:p-8" aria-live="polite">
        <Icon aria-hidden="true" className="text-primary" size={36} />
        <h1 id="payment-title" className="text-2xl font-bold">
          {title}
        </h1>
        <p className="text-muted">{refunds[refundStatus] ?? hint}</p>
      </div>
      <div className="space-y-4 border-y border-dashed border-border bg-background p-5 sm:px-8">
        <h2 className="break-words text-xl font-semibold">{showtime.movieTitle}</h2>
        <dl className="space-y-3">
          {[
            ['Mã đặt chỗ', bookingCode],
            ['Rạp', showtime.cinemaName + ' · ' + showtime.roomName],
            ['Suất chiếu', formatVietnamTime(showtime.startAt)],
            ['Ghế', seats.map((s) => s.seatCode).join(', ')],
            ['Tổng tiền', formatVnd(totalVnd)],
          ].map(([term, value]) => (
            <div key={term} className="flex justify-between gap-4">
              <dt className="shrink-0 text-muted">{term}</dt>
              <dd className="min-w-0 break-words text-right font-semibold">{value}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="flex flex-wrap gap-3 p-5 sm:px-8">
        <Button disabled={query.isFetching} onClick={() => query.refetch()}>
          <RefreshCw className="mr-2" size={16} aria-hidden="true" />
          Kiểm tra lại
        </Button>
        <Button asChild variant="outline">
          <Link to="/">Về trang chủ</Link>
        </Button>
      </div>
    </section>
  );
}
