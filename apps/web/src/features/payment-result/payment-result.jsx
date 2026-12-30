import { sandboxPaymentUrl } from './vnpay-url.js';
import { Badge, Card } from '../../components/ui/feedback.jsx';
import { useEffect, useState } from 'react';
import { useSearchParams, Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, Clock3, CircleAlert, RefreshCw } from 'lucide-react';
import { z } from 'zod';
import { apiRequest } from '../../lib/api-client.js';
import { formatVnd, formatVietnamTime } from '../../lib/format.js';
import { Button } from '../../components/ui/button.jsx';
import { ErrorState, LoadingState, EmptyState } from '../../components/async-state.jsx';

const codeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^CBK[A-Z0-9]{4,13}$/);
const maxChecks = 12;
const paymentId = z.uuid();
function continuation(value) {
  if (!value || !URL.canParse(value)) return null;
  const url = new URL(value);
  const id = paymentId.safeParse(url.searchParams.get('paymentId'));
  if (!id.success || !['http:', 'https:'].includes(url.protocol)) return null;
  // Rebuild the one canonical same-origin destination issued by Payment.
  const path = '/payment/mock?paymentId=' + id.data;
  return value === window.location.origin + path ? path : null;
}

const bookingSchema = z.object({
  bookingCode: codeSchema,
  paymentUrl: z.string().nullish(),
  expiresAt: z.iso.datetime().nullish(),
  status: z.enum(['PENDING_PAYMENT', 'CONFIRMED', 'PAYMENT_FAILED', 'EXPIRED', 'CANCELLED']),
  refundMethod: z.enum(['MANUAL', 'MANUAL_SIMULATED', 'AUTO']).optional(),
  refundStatus: z.enum(['NONE', 'PENDING', 'FAILED', 'SUCCEEDED', 'MANUAL_REVIEW']),
  totalVnd: z.int().positive(),
  seats: z.array(z.object({ seatCode: z.string() })),
  showtime: z.object({
    movieTitle: z.string(),
    cinemaName: z.string(),
    roomName: z.string(),
    startAt: z.iso.datetime(),
  }),
});
const states = {
  PENDING_PAYMENT: [Clock3, 'Đang chờ thanh toán', 'Đơn này chưa được xác nhận.'],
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
  return {
    ...booking,
    paymentUrl: sandboxPaymentUrl(booking.paymentUrl, code) ?? continuation(booking.paymentUrl),
  };
}
function ContinuePayment({ bookingCode, path, expiresAt }) {
  const [expired, setExpired] = useState(false);
  const deadline = Date.parse(expiresAt);
  useEffect(() => {
    const remaining = deadline - Date.now();
    if (!(remaining > 0)) return;
    const timer = setTimeout(() => setExpired(true), Math.min(remaining, 2147483647));
    return () => clearTimeout(timer);
  }, [deadline]);
  if (path.startsWith('https://')) {
    if (expired || !(deadline > Date.now())) return null;
    return (
      <Button asChild className="min-h-11 md:col-span-2">
        <a
          href={path}
          referrerPolicy="no-referrer"
          onClick={(event) => {
            if (Date.now() >= deadline) event.preventDefault();
          }}
        >
          Tiếp tục thanh toán
        </a>
      </Button>
    );
  }
  if (expired || !(deadline > Date.now())) return null;
  const directPath =
    path + (path.includes('?') ? '&' : '?') + 'bookingCode=' + encodeURIComponent(bookingCode);
  return (
    <Button asChild className="min-h-11 md:col-span-2">
      <Link
        to={directPath}
        referrerPolicy="no-referrer"
        onClick={(event) => {
          if (Date.now() >= deadline) event.preventDefault();
        }}
      >
        Tiếp tục thanh toán
      </Link>
    </Button>
  );
}

export function PaymentResult() {
  const [params] = useSearchParams();
  const codes = params.getAll('bookingCode');
  const code = codes.length === 1 ? codeSchema.safeParse(codes[0]).data : undefined;
  const query = useQuery({
    queryKey: ['booking', code, 'payment-result'],
    enabled: Boolean(code),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: ({ signal }) => readBooking(code, signal),
    refetchInterval: ({ state }) =>
      state.data?.refundStatus === 'MANUAL_REVIEW'
        ? 15000
        : state.status === 'success' &&
            state.dataUpdateCount < maxChecks &&
            (state.data?.status === 'PENDING_PAYMENT' || state.data?.refundStatus === 'PENDING')
          ? 5000
          : false,
  });
  if (!code || query.isError)
    return (
      <section className="mx-auto max-w-xl space-y-4 [&_button]:min-h-11">
        <h1 className="font-display text-2xl font-bold leading-[1.35]">Kết quả thanh toán</h1>
        {!code ? (
          <EmptyState
            title="Thiếu mã đặt chỗ hợp lệ"
            description="Mở lại đường dẫn từ trang đặt vé."
          />
        ) : (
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
        )}
        <Button asChild variant="outline" className="min-h-11">
          <Link to="/">Về trang chủ</Link>
        </Button>
      </section>
    );
  if (query.isPending) return <LoadingState label="Đang kiểm tra đơn vé…" />;
  const { bookingCode, status, refundStatus, showtime, seats, totalVnd, paymentUrl, expiresAt } =
    query.data;
  const [Icon, title, hint] = states[status];
  return (
    <Card
      role="region"
      aria-labelledby="payment-title"
      className="mx-auto max-w-xl rounded-2xl p-0 shadow-sm wrap-anywhere"
    >
      <div className="space-y-3 p-5 md:p-8" aria-live="polite">
        <Badge className="items-center gap-2 text-sm">
          <Icon aria-hidden="true" size={22} />
          Kết quả thanh toán
        </Badge>
        <h1
          id="payment-title"
          className="font-display text-2xl font-bold leading-[1.35] tracking-tight md:text-3xl"
        >
          {title}
        </h1>
        <p className="text-muted-foreground">{hint}</p>
        {refunds[refundStatus] && (
          <p className="font-semibold">
            {query.data.refundMethod === 'MANUAL_SIMULATED'
              ? 'Đã hủy vé và hoàn tiền mô phỏng'
              : query.data.refundMethod === 'MANUAL'
                ? 'Đã hủy vé và ghi nhận hoàn tiền'
                : refunds[refundStatus]}
          </p>
        )}
      </div>
      <div className="space-y-4 border-y border-dashed border-border bg-background p-5 md:px-8">
        <h2 className="break-words text-xl font-semibold">{showtime.movieTitle}</h2>
        <dl className="space-y-3">
          {[
            ['Mã đặt chỗ', bookingCode],
            ['Rạp', showtime.cinemaName + ' · ' + showtime.roomName],
            ['Suất chiếu', formatVietnamTime(showtime.startAt)],
            ['Ghế', seats.map((s) => s.seatCode).join(', ')],
          ].map(([term, value]) => (
            <div
              key={term}
              className="flex flex-wrap justify-between gap-x-4 gap-y-1 text-sm md:text-base"
            >
              <dt className="shrink-0 text-muted-foreground">{term}</dt>
              <dd className="min-w-0 flex-[1_1_9rem] text-right font-semibold">{value}</dd>
            </div>
          ))}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
            <dt className="font-medium">Tổng tiền</dt>
            <dd className="text-xl font-bold tabular-nums">{formatVnd(totalVnd)}</dd>
          </div>
        </dl>
      </div>
      <div className="grid gap-3 p-5 md:grid-cols-2 md:px-8">
        {status === 'PENDING_PAYMENT' && paymentUrl && expiresAt && (
          <ContinuePayment
            bookingCode={bookingCode}
            key={bookingCode + expiresAt}
            path={paymentUrl}
            expiresAt={expiresAt}
          />
        )}
        {status === 'CONFIRMED' && (
          <Button asChild>
            <Link to={'/bookings/' + bookingCode}>Xem vé</Link>
          </Button>
        )}
        <Button className="min-h-11" loading={query.isFetching} onClick={() => query.refetch()}>
          <RefreshCw className="mr-2" size={16} aria-hidden="true" />
          {query.isFetching ? 'Đang kiểm tra…' : 'Kiểm tra lại'}
        </Button>
        <Button asChild variant="outline" className="min-h-11">
          <Link to="/">Về trang chủ</Link>
        </Button>
      </div>
    </Card>
  );
}
