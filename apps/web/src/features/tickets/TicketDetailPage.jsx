import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, Copy, EyeOff, QrCode, ShieldAlert } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useParams } from 'react-router';
import { useAuth } from '../../app/auth-context.js';
import { ErrorState, LoadingState } from '../../components/async-state.jsx';
import { Button } from '../../components/ui/button.jsx';
import { formatVietnamTime } from '../../lib/format.js';
import {
  accessGuestTicket,
  fetchCustomerTicket,
  getTicketErrorMessage,
  getTicketStatusMeta,
  guestTicketAccessSchema,
  resolveTicketsSessionId,
  ticketCodeSchema,
  ticketsQueryKeys,
} from './tickets.api.js';

function TicketCard({ ticket, onHide }) {
  const [copied, setCopied] = useState(false);
  const statusMeta = getTicketStatusMeta(ticket.status);

  useEffect(() => {
    if (!copied) return undefined;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function handleCopyQrToken() {
    if (!ticket.qrToken || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(ticket.qrToken);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <article
      aria-label={`Vé điện tử ${ticket.ticketCode}`}
      className="mx-auto w-full max-w-xl overflow-hidden border border-[var(--border)] shadow-sm"
    >
      <div
        className="flex flex-col gap-5 p-6"
        style={{
          backgroundColor: 'var(--ticket-background)',
          color: 'var(--ticket-foreground)',
        }}
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-xs font-bold uppercase tracking-widest opacity-80">
              Vé xem phim Cinebook
            </p>
            <h2 className="mt-1 font-display text-2xl font-bold leading-[1.35]">
              {ticket.showtime.movieTitle}
            </h2>
          </div>
          <span
            className="border bg-[var(--background)] px-2.5 py-1 text-xs font-bold"
            style={statusMeta.style}
          >
            {statusMeta.label}
          </span>
        </div>

        <dl className="grid grid-cols-2 gap-4 text-sm">
          <div>
            <dt className="text-xs uppercase tracking-wide opacity-75">Rạp & Phòng</dt>
            <dd className="mt-0.5 font-bold">
              {ticket.showtime.cinemaName} · {ticket.showtime.roomName}
            </dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide opacity-75">Suất chiếu</dt>
            <dd className="mt-0.5 font-bold">{formatVietnamTime(ticket.showtime.startAt)}</dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide opacity-75">Ghế</dt>
            <dd className="mt-0.5 text-lg font-bold">
              {ticket.seatCode}{' '}
              <span className="text-xs font-normal opacity-80">({ticket.seatType})</span>
            </dd>
          </div>
          <div>
            <dt className="text-xs uppercase tracking-wide opacity-75">Mã vé / Mã đơn</dt>
            <dd className="mt-0.5 font-mono text-xs font-bold">
              {ticket.ticketCode} / {ticket.bookingCode}
            </dd>
          </div>
        </dl>

        {ticket.checkedInAt && (
          <p className="border border-current/25 px-3 py-2 text-xs">
            Đã check-in lúc:{' '}
            <strong className="font-bold">{formatVietnamTime(ticket.checkedInAt)}</strong>
          </p>
        )}
      </div>

      <div
        className="flex flex-col items-center gap-4 border-t-2 border-dashed border-[var(--border)] p-6 text-center"
        style={{
          backgroundColor: 'var(--ticket-footer-background)',
          color: 'var(--ticket-footer-foreground)',
        }}
      >
        {ticket.qrToken ? (
          <>
            <div
              className="flex flex-col items-center gap-3 border border-[var(--border)] p-4"
              style={{
                backgroundColor: 'var(--qr-background)',
                color: 'var(--qr-foreground)',
              }}
            >
              <QrCode className="h-16 w-16" aria-hidden="true" />
              <p className="text-xs font-bold uppercase tracking-wider">Mã xác thực check-in</p>
              <code
                data-testid="ticket-qr-token"
                className="max-w-full break-all font-mono text-xs font-bold select-all"
              >
                {ticket.qrToken}
              </code>
            </div>

            <div className="flex flex-wrap justify-center gap-2">
              <Button type="button" variant="outline" onClick={handleCopyQrToken}>
                {copied ? (
                  <>
                    <Check className="mr-1.5 h-4 w-4" aria-hidden="true" />
                    Đã sao chép mã QR
                  </>
                ) : (
                  <>
                    <Copy className="mr-1.5 h-4 w-4" aria-hidden="true" />
                    Sao chép mã QR
                  </>
                )}
              </Button>
              {onHide && (
                <Button type="button" variant="ghost" onClick={onHide}>
                  <EyeOff className="mr-1.5 h-4 w-4" aria-hidden="true" />
                  Ẩn mã QR
                </Button>
              )}
            </div>

            <p className="max-w-md text-xs opacity-80">
              Mã QR chỉ được giữ tạm trong bộ nhớ trình duyệt khi trang đang mở và không lưu vào bộ
              nhớ cục bộ. Vui lòng không chia sẻ mã này cho người khác.
            </p>
          </>
        ) : (
          <div className="flex flex-col items-center gap-2 py-2">
            <ShieldAlert className="h-8 w-8 opacity-75" aria-hidden="true" />
            <p className="text-sm font-bold">Mã QR không khả dụng</p>
            <p className="max-w-sm text-xs opacity-80">
              Vé này hiện không ở trạng thái có thể sử dụng check-in hoặc đơn đặt vé chưa hoàn tất
              xác nhận.
            </p>
          </div>
        )}
      </div>
    </article>
  );
}

function TicketDetailContent({ normalizedTicketCode, accessToken, sessionId }) {
  const [guestTicket, setGuestTicket] = useState(null);
  const [guestError, setGuestError] = useState(null);
  const [forceGuestMode, setForceGuestMode] = useState(false);
  const mountedRef = useRef(true);
  const activeTicketCodeRef = useRef(normalizedTicketCode);
  const lookupSessionRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    activeTicketCodeRef.current = normalizedTicketCode;
    return () => {
      mountedRef.current = false;
      lookupSessionRef.current += 1;
    };
  }, [normalizedTicketCode]);

  useEffect(() => {
    lookupSessionRef.current += 1;
    setGuestTicket(null);
    setGuestError(null);
  }, [accessToken]);

  const useCustomerLookup = Boolean(accessToken) && !forceGuestMode;

  const customerTicketQuery = useQuery({
    queryKey: ticketsQueryKeys.ticket(normalizedTicketCode, sessionId),
    queryFn: ({ signal }) => fetchCustomerTicket(normalizedTicketCode, { accessToken, signal }),
    enabled: useCustomerLookup && sessionId > 0,
    gcTime: 0,
    staleTime: 0,
    retry: false,
  });

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm({
    resolver: zodResolver(guestTicketAccessSchema),
    defaultValues: {
      bookingCode: '',
      email: '',
    },
  });

  const isCurrentSession = (variables) =>
    mountedRef.current &&
    activeTicketCodeRef.current === variables.ticketCode &&
    lookupSessionRef.current === variables.sessionId;

  const guestAccessMutation = useMutation({
    mutationFn: ({ ticketCode, values }) => accessGuestTicket(ticketCode, values),
    onSuccess: (data, variables) => {
      if (!isCurrentSession(variables)) return;
      setGuestError(null);
      setGuestTicket(data);
    },
    onError: (error, variables) => {
      if (!isCurrentSession(variables)) return;
      setGuestTicket(null);
      setGuestError(error);
    },
  });

  const activeTicket = useCustomerLookup ? customerTicketQuery.data : guestTicket;

  if (activeTicket) {
    return (
      <div className="flex flex-col gap-4">
        <TicketCard
          ticket={activeTicket}
          onHide={
            !useCustomerLookup
              ? () => {
                  lookupSessionRef.current += 1;
                  setGuestTicket(null);
                  setGuestError(null);
                }
              : undefined
          }
        />
        <div className="flex justify-center">
          <Button asChild variant="outline">
            <Link to={`/bookings/${activeTicket.bookingCode}`}>Xem thông tin đơn đặt vé</Link>
          </Button>
        </div>
      </div>
    );
  }

  if (useCustomerLookup) {
    if (customerTicketQuery.isPending) {
      return <LoadingState label="Đang xác thực và tải mã vé QR…" />;
    }
    return (
      <div className="flex flex-col gap-4">
        <ErrorState
          message={getTicketErrorMessage(customerTicketQuery.error)}
          onRetry={() => customerTicketQuery.refetch()}
        />
        <div className="flex flex-wrap gap-3">
          <Button type="button" variant="outline" onClick={() => setForceGuestMode(true)}>
            Xác minh bằng mã đơn & email (khách)
          </Button>
        </div>
      </div>
    );
  }

  return (
    <form
      onSubmit={handleSubmit((values) => {
        lookupSessionRef.current += 1;
        setGuestError(null);
        guestAccessMutation.mutate({
          ticketCode: normalizedTicketCode,
          sessionId: lookupSessionRef.current,
          values,
        });
      })}
      noValidate
      className="flex flex-col gap-4 border border-[var(--border)] bg-[var(--surface)] p-6"
    >
      <div>
        <h2 className="text-lg font-bold text-[var(--foreground)]">Xác minh quyền sở hữu vé</h2>
        <p className="mt-1 text-sm text-[var(--muted-foreground)]">
          Nhập mã đơn đặt vé và email đã dùng khi mua. Thông tin được gửi bảo mật trong nội dung yêu
          cầu POST và không xuất hiện trên URL.
        </p>
      </div>

      <label className="flex flex-col gap-1.5 text-sm font-bold text-[var(--foreground)]">
        Mã đơn đặt vé
        <input
          type="text"
          placeholder="Ví dụ: CBK9F4K2M8"
          autoComplete="off"
          className="border border-[var(--border)] bg-[var(--background)] px-3 py-2 font-mono text-sm font-normal uppercase text-[var(--foreground)]"
          {...register('bookingCode')}
        />
        {errors.bookingCode && (
          <span role="alert" className="text-xs font-normal text-[var(--destructive)]">
            {errors.bookingCode.message}
          </span>
        )}
      </label>

      <label className="flex flex-col gap-1.5 text-sm font-bold text-[var(--foreground)]">
        Email đặt vé
        <input
          type="email"
          placeholder="khachhang@example.com"
          autoComplete="email"
          className="border border-[var(--border)] bg-[var(--background)] px-3 py-2 text-sm font-normal text-[var(--foreground)]"
          {...register('email')}
        />
        {errors.email && (
          <span role="alert" className="text-xs font-normal text-[var(--destructive)]">
            {errors.email.message}
          </span>
        )}
      </label>

      {guestError && <ErrorState message={getTicketErrorMessage(guestError)} />}

      <div className="flex flex-wrap gap-3 pt-1">
        <Button type="submit" variant="primary" disabled={guestAccessMutation.isPending}>
          {guestAccessMutation.isPending ? 'Đang xác minh…' : 'Mở vé & mã QR'}
        </Button>
        {accessToken && forceGuestMode && (
          <Button type="button" variant="outline" onClick={() => setForceGuestMode(false)}>
            Thử lại bằng tài khoản đang đăng nhập
          </Button>
        )}
      </div>
    </form>
  );
}

export function TicketDetailPage() {
  const { ticketCode: rawTicketCode = '' } = useParams();
  const { accessToken, user } = useAuth();
  const queryClient = useQueryClient();
  const sessionId = resolveTicketsSessionId(accessToken, user);

  useEffect(() => {
    if (sessionId === 0) {
      queryClient.cancelQueries({ queryKey: ticketsQueryKeys.all });
      queryClient.removeQueries({ queryKey: ticketsQueryKeys.all });
      return;
    }
    const predicate = (query) =>
      query.queryKey[0] === ticketsQueryKeys.all[0] && query.queryKey[2] !== sessionId;
    queryClient.cancelQueries({ predicate });
    queryClient.removeQueries({ predicate });
  }, [queryClient, sessionId]);

  const parsedCode = ticketCodeSchema.safeParse(rawTicketCode);
  const normalizedTicketCode = parsedCode.success ? parsedCode.data : null;

  return (
    <section className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-8">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] pb-4">
        <div>
          <p className="text-xs font-bold uppercase tracking-widest text-[var(--muted-foreground)]">
            Vé điện tử
          </p>
          <h1 className="mt-1 font-display text-3xl font-bold leading-[1.35] text-[var(--foreground)]">
            Chi tiết vé {normalizedTicketCode || rawTicketCode.toUpperCase()}
          </h1>
        </div>
        <Button asChild variant="outline">
          <Link to={accessToken ? '/account/bookings' : '/bookings'}>
            <ArrowLeft className="mr-1.5 h-4 w-4" aria-hidden="true" />
            {accessToken ? 'Lịch sử đặt vé' : 'Tra cứu đơn'}
          </Link>
        </Button>
      </div>

      {!normalizedTicketCode ? (
        <ErrorState message={parsedCode.error.issues[0]?.message || 'Mã vé không hợp lệ.'} />
      ) : (
        <TicketDetailContent
          key={`${normalizedTicketCode}:${sessionId}`}
          normalizedTicketCode={normalizedTicketCode}
          accessToken={accessToken}
          sessionId={sessionId}
        />
      )}
    </section>
  );
}
