import { Badge, Card } from '../../components/ui/feedback.jsx';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import { CheckCircle2, CircleAlert, Clock3, ShieldCheck, XCircle } from 'lucide-react';
import { z } from 'zod';
import { formatVnd, formatVietnamTime } from '../../lib/format.js';
import { Button } from '../../components/ui/button.jsx';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';

const paymentIdSchema = z.uuid();
const bookingCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^CBK[A-Z0-9]{4,13}$/);

const paymentSchema = z.object({
  paymentId: paymentIdSchema,
  bookingReference: bookingCodeSchema,
  amountVnd: z.int().positive().max(2147483647),
  currency: z.literal('VND'),
  status: z.enum(['PENDING', 'SUCCEEDED', 'FAILED', 'REFUNDED']),
  expiresAt: z.iso.datetime(),
  description: z.string().nullish(),
});

const outcomeSchema = z.object({
  outcome: z.enum(['RECORDED', 'REPLAY', 'CONFLICT', 'EXPIRED']),
});

const statusCopy = {
  SUCCEEDED: [
    CheckCircle2,
    'Giao dịch đã được ghi nhận thành công',
    'Kết quả vé điện tử được xác nhận chính thức tại trang kết quả đặt vé.',
  ],
  FAILED: [
    XCircle,
    'Giao dịch đã được ghi nhận thất bại',
    'Đơn này chưa được cấp vé. Bạn có thể kiểm tra lại trạng thái đơn đặt chỗ.',
  ],
  REFUNDED: [
    CircleAlert,
    'Giao dịch đã được hoàn tiền',
    'Mở trang kết quả để xem trạng thái cập nhật mới nhất của đơn đặt chỗ.',
  ],
};

function formatRemaining(remainingMs) {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
  const minutes = String(Math.floor(totalSeconds / 60)).padStart(2, '0');
  const seconds = String(totalSeconds % 60).padStart(2, '0');
  return `${minutes}:${seconds}`;
}

function buildResultPath(bookingReference) {
  return '/payment/result?bookingCode=' + encodeURIComponent(bookingReference);
}

async function readPayment(loadPayment, expectedId, signal) {
  const raw = await loadPayment(expectedId, { signal });
  const parsed = paymentSchema.parse(raw);
  if (parsed.paymentId !== expectedId) {
    throw new Error('Mã giao dịch không khớp');
  }
  return parsed;
}

export function PaymentMock({ loadPayment, submitOutcome, scopeKey }) {
  const [params] = useSearchParams();
  const rawIds = params.getAll('paymentId');
  const paymentId = rawIds.length === 1 ? paymentIdSchema.safeParse(rawIds[0]).data : undefined;

  if (!paymentId || !loadPayment || !submitOutcome) {
    return (
      <section className="mx-auto max-w-xl space-y-4 [&_button]:min-h-11">
        <h1 className="font-display text-2xl font-bold leading-[1.35]">Cổng thanh toán giả lập</h1>
        {paymentId ? (
          <EmptyState
            title="Thanh toán giả lập chưa được bật"
            description="Vui lòng quay lại trang đặt vé để kiểm tra đơn."
          />
        ) : (
          <EmptyState
            title="Thiếu mã giao dịch hợp lệ"
            description="Mở lại đường dẫn thanh toán từ đơn đặt vé của bạn."
          />
        )}
        <Button asChild variant="outline" className="min-h-11">
          <Link to="/">Về trang chủ</Link>
        </Button>
      </section>
    );
  }

  return (
    <PaymentMockSession
      key={JSON.stringify([scopeKey, paymentId])}
      scopeKey={scopeKey}
      paymentId={paymentId}
      loadPayment={loadPayment}
      submitOutcome={submitOutcome}
    />
  );
}

function PaymentMockSession({ scopeKey, paymentId, loadPayment, submitOutcome }) {
  const navigate = useNavigate();
  const mountedRef = useRef(true);
  const submittingRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const query = useQuery({
    queryKey: ['payment-mock', scopeKey, paymentId],
    enabled: Boolean(paymentId),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: ({ signal }) => readPayment(loadPayment, paymentId, signal),
  });

  const payment = query.data;
  const deadline = payment ? Date.parse(payment.expiresAt) : NaN;
  const [now, setNow] = useState(() => Date.now());
  const [outcomeNotice, setOutcomeNotice] = useState(null);

  const isPendingStatus = payment?.status === 'PENDING';
  const remainingMs = Number.isFinite(deadline) ? deadline - now : 0;
  const isExpired = isPendingStatus && (remainingMs <= 0 || outcomeNotice?.outcome === 'EXPIRED');
  const hasConflict = outcomeNotice?.outcome === 'CONFLICT';

  useEffect(() => {
    if (!isPendingStatus || !Number.isFinite(deadline)) return undefined;
    if (Date.now() >= deadline) return undefined;
    const timer = setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= deadline) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [isPendingStatus, deadline]);

  const mutation = useMutation({
    mutationFn: async (status) => {
      if (!payment || Date.now() >= deadline) {
        return { outcome: 'EXPIRED' };
      }
      const raw = await submitOutcome({ paymentId: payment.paymentId, status });
      return outcomeSchema.parse(raw);
    },
    onSuccess: (result) => {
      if (!mountedRef.current || !payment) return;
      if (result.outcome === 'RECORDED' || result.outcome === 'REPLAY') {
        navigate(buildResultPath(payment.bookingReference), { replace: true });
        return;
      }
      submittingRef.current = false;
      if (result.outcome === 'EXPIRED') {
        setOutcomeNotice({
          outcome: result.outcome,
          tone: 'warning',
          message:
            'Giao dịch đã hết hạn thanh toán. Hệ thống không ghi nhận kết quả mới. Vui lòng kiểm tra trạng thái đơn đặt chỗ.',
        });
        return;
      }
      setOutcomeNotice({
        outcome: result.outcome,
        tone: 'warning',
        message:
          'Giao dịch đã có kết quả trước đó nên không thể thay đổi. Vui lòng kiểm tra trạng thái chính thức tại trang kết quả.',
      });
    },
    onError: (error) => {
      if (!mountedRef.current) return;
      submittingRef.current = false;
      setOutcomeNotice({
        tone: 'error',
        message:
          error?.status === 429
            ? 'Bạn đã gửi quá nhiều yêu cầu. Vui lòng chờ một lát rồi thử lại.'
            : 'Chưa thể gửi kết quả thanh toán giả lập. Vui lòng thử lại hoặc kiểm tra trạng thái đơn.',
      });
    },
  });

  if (query.isError) {
    return (
      <section className="mx-auto max-w-xl space-y-4 [&_button]:min-h-11">
        <h1 className="font-display text-2xl font-bold leading-[1.35]">Cổng thanh toán giả lập</h1>
        <ErrorState
          message={
            query.error?.status === 404
              ? 'Không tìm thấy giao dịch thanh toán.'
              : query.error?.status === 429
                ? 'Bạn đã kiểm tra quá nhiều lần. Vui lòng chờ trước khi thử lại.'
                : 'Chưa thể tải thông tin giao dịch thanh toán.'
          }
          onRetry={() => query.refetch()}
        />
        <Button asChild variant="outline" className="min-h-11">
          <Link to="/">Về trang chủ</Link>
        </Button>
      </section>
    );
  }

  if (query.isPending) {
    return <LoadingState label="Đang tải thông tin giao dịch…" />;
  }

  const resultPath = buildResultPath(payment.bookingReference);
  const canSubmit = isPendingStatus && !isExpired && !mutation.isPending;
  const pendingStatus = mutation.isPending ? mutation.variables : null;
  const terminalState = statusCopy[payment.status];
  const TerminalIcon = terminalState?.[0] ?? Clock3;

  const handleDecision = (status) => {
    if (submittingRef.current || mutation.isPending) return;
    setOutcomeNotice(null);
    if (Date.now() >= deadline) {
      setNow(Date.now());
      setOutcomeNotice({
        tone: 'warning',
        message: 'Giao dịch đã hết hạn thanh toán. Không thể tiếp tục xác nhận.',
      });
      return;
    }
    submittingRef.current = true;
    mutation.mutate(status);
  };

  return (
    <Card
      role="region"
      aria-labelledby="mock-payment-title"
      className="mx-auto max-w-xl rounded-2xl p-0 shadow-sm wrap-anywhere"
    >
      <div className="space-y-3 p-5 md:p-8" aria-live="polite">
        <Badge className="items-center gap-2 text-sm">
          <ShieldCheck aria-hidden="true" size={20} />
          Môi trường thanh toán giả lập
        </Badge>
        <h1
          id="mock-payment-title"
          className="font-display text-2xl font-bold leading-[1.35] tracking-tight md:text-3xl"
        >
          {terminalState
            ? terminalState[1]
            : isExpired
              ? 'Giao dịch đã hết hạn thanh toán'
              : hasConflict
                ? 'Giao dịch đã có kết quả'
                : 'Xác nhận kết quả thanh toán giả lập'}
        </h1>
        <p className="text-sm text-muted-foreground md:text-base">
          {terminalState
            ? terminalState[2]
            : isExpired
              ? 'Thời gian giữ ghế 7 phút đã kết thúc nên bạn không thể hoàn tất giao dịch này.'
              : 'Cổng thanh toán mô phỏng phục vụ demo, không thu thập thông tin thẻ thật. Trạng thái vé cuối cùng chỉ được xác nhận tại trang kết quả qua hệ thống đặt vé.'}
        </p>
      </div>

      <div className="space-y-4 border-y border-dashed border-border bg-background p-5 md:px-8">
        <dl className="space-y-3 text-sm md:text-base">
          <div className="flex flex-wrap justify-between gap-x-4 gap-y-1">
            <dt className="shrink-0 text-muted-foreground">Mã đặt chỗ</dt>
            <dd className="min-w-0 flex-[1_1_9rem] text-right font-semibold">
              {payment.bookingReference}
            </dd>
          </div>
          {payment.description && (
            <div className="flex flex-wrap justify-between gap-x-4 gap-y-1">
              <dt className="shrink-0 text-muted-foreground">Nội dung</dt>
              <dd className="min-w-0 flex-[1_1_9rem] text-right font-medium">
                {payment.description}
              </dd>
            </div>
          )}
          <div className="flex flex-wrap justify-between gap-x-4 gap-y-1">
            <dt className="shrink-0 text-muted-foreground">Hạn thanh toán</dt>
            <dd className="min-w-0 flex-[1_1_9rem] text-right font-medium">
              {formatVietnamTime(payment.expiresAt)}
            </dd>
          </div>
          {isPendingStatus && (
            <div className="flex flex-wrap justify-between gap-x-4 gap-y-1">
              <dt className="shrink-0 text-muted-foreground">Thời gian còn lại</dt>
              <dd
                className={`min-w-0 flex-[1_1_9rem] text-right font-bold tabular-nums ${
                  isExpired ? 'text-destructive' : 'text-warning-foreground'
                }`}
              >
                {isExpired ? '00:00 (Đã hết hạn)' : formatRemaining(remainingMs)}
              </dd>
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
            <dt className="font-medium">Số tiền thanh toán</dt>
            <dd className="text-xl font-bold tabular-nums">{formatVnd(payment.amountVnd)}</dd>
          </div>
        </dl>
      </div>

      <div className="space-y-4 p-5 md:px-8">
        {outcomeNotice && (
          <div
            role="alert"
            className={`rounded-lg border p-4 text-sm ${
              outcomeNotice.tone === 'error'
                ? 'border-destructive bg-surface text-destructive'
                : 'border-border-interactive bg-surface-elevated text-warning-foreground'
            }`}
          >
            {outcomeNotice.message}
          </div>
        )}

        {isPendingStatus && !isExpired && !hasConflict ? (
          <div className="grid gap-3 md:grid-cols-2">
            <Button
              type="button"
              className="min-h-11"
              loading={pendingStatus === 'SUCCEEDED'}
              disabled={!canSubmit}
              onClick={() => handleDecision('SUCCEEDED')}
            >
              {pendingStatus === 'SUCCEEDED'
                ? 'Đang gửi kết quả…'
                : 'Giả lập thanh toán thành công'}
            </Button>
            <Button
              type="button"
              variant="destructive"
              className="min-h-11"
              loading={pendingStatus === 'FAILED'}
              disabled={!canSubmit}
              onClick={() => handleDecision('FAILED')}
            >
              {pendingStatus === 'FAILED' ? 'Đang gửi kết quả…' : 'Giả lập thanh toán thất bại'}
            </Button>
            <Button asChild variant="outline" className="min-h-11 md:col-span-2">
              <Link to={resultPath}>Quay lại kiểm tra trạng thái đơn</Link>
            </Button>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <TerminalIcon aria-hidden="true" size={18} />
              <span>Không thể gửi lại thao tác thanh toán cho giao dịch này.</span>
            </div>
            <div className="grid gap-3 md:grid-cols-2">
              <Button asChild className="min-h-11">
                <Link to={resultPath}>Xem kết quả đơn vé</Link>
              </Button>
              <Button asChild variant="outline" className="min-h-11">
                <Link to="/">Về trang chủ</Link>
              </Button>
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}
