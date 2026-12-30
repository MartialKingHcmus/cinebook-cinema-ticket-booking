import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileDown,
  Printer,
  ShieldAlert,
  Ticket,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useParams } from 'react-router';
import { useAuth } from '../../app/auth-context.js';
import { ErrorState, LoadingState } from '../../components/async-state.jsx';
import { Button } from '../../components/ui/button.jsx';
import { Card } from '../../components/ui/feedback.jsx';
import { Input } from '../../components/ui/fields.jsx';
import { formatVietnamClock, formatVietnamDate, formatVietnamTime } from '../../lib/format.js';
import { displayMovieDuration, movieBackdrop } from '../movies/movie-presentation.js';
import { fetchPublicMovies, movieQueryKeys } from '../movies/movies.api.js';
import { buildQrSvgPath, encodeQrMatrix } from './qr-code.js';
import { downloadTicketPdf } from './ticket-pdf.js';
import {
  accessGuestTicket,
  fetchCustomerTicket,
  getRefundStatusLabel,
  getTicketErrorMessage,
  getTicketStatusMeta,
  guestTicketAccessSchema,
  resolveTicketsSessionId,
  ticketCodeSchema,
  ticketsQueryKeys,
} from './tickets.api.js';
import './ticket-print.css';

const QR_QUIET_ZONE = 4;
const QR_DOWNLOAD_PX = 512;

const SEAT_TYPE_DISPLAY = {
  NORMAL: 'Ghế thường',
  VIP: 'Ghế VIP',
  COUPLE: 'Ghế đôi',
};

function downloadQrAsPng(qrMatrix, ticketCode) {
  const totalModules = qrMatrix.size + QR_QUIET_ZONE * 2;
  const scale = Math.max(4, Math.floor(QR_DOWNLOAD_PX / totalModules));
  const canvasSize = totalModules * scale;

  const canvas = document.createElement('canvas');
  canvas.width = canvasSize;
  canvas.height = canvasSize;
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvasSize, canvasSize);
  ctx.fillStyle = '#090e17';

  for (let r = 0; r < qrMatrix.size; r += 1) {
    for (let c = 0; c < qrMatrix.size; c += 1) {
      if (!qrMatrix.modules[r][c]) continue;
      ctx.fillRect((c + QR_QUIET_ZONE) * scale, (r + QR_QUIET_ZONE) * scale, scale, scale);
    }
  }

  const dataUrl = canvas.toDataURL('image/png');
  const link = document.createElement('a');
  link.href = dataUrl;
  link.download = `cinebook-qr-${ticketCode}.png`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  return true;
}

function RealTicketQr({ qrToken, ticketCode }) {
  const encoded = useMemo(() => {
    try {
      const matrix = encodeQrMatrix(qrToken);
      return {
        matrix,
        viewBoxSize: matrix.size + QR_QUIET_ZONE * 2,
        pathData: buildQrSvgPath(matrix.modules, QR_QUIET_ZONE),
      };
    } catch {
      return null;
    }
  }, [qrToken]);

  if (!encoded) {
    return (
      <div className="flex h-44 w-44 flex-col items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--qr-background)] p-3 text-center text-xs text-[var(--qr-foreground)]">
        <ShieldAlert className="mb-1.5 h-6 w-6 opacity-70" aria-hidden="true" />
        <span>Không thể tạo ảnh QR cho mã này.</span>
      </div>
    );
  }

  return (
    <div
      className="mx-auto flex items-center justify-center rounded-2xl border border-[var(--border)] p-3 shadow-md"
      style={{
        backgroundColor: 'var(--qr-background)',
        color: 'var(--qr-foreground)',
      }}
    >
      <svg
        data-testid="ticket-qr-svg"
        role="img"
        aria-label={`Mã QR check-in vé ${ticketCode}`}
        viewBox={`0 0 ${encoded.viewBoxSize} ${encoded.viewBoxSize}`}
        className="h-44 w-44 sm:h-48 sm:w-48"
        shapeRendering="crispEdges"
      >
        <rect width={encoded.viewBoxSize} height={encoded.viewBoxSize} fill="#ffffff" />
        <path d={encoded.pathData} fill="#090e17" />
      </svg>
    </div>
  );
}

function formatCheckInWindow(startAtIso) {
  const startMs = Date.parse(startAtIso);
  if (Number.isNaN(startMs)) return null;
  const openClock = formatVietnamClock(startMs - 30 * 60_000);
  const closeClock = formatVietnamClock(startMs + 15 * 60_000);
  return openClock && closeClock ? `${openClock} đến ${closeClock}` : null;
}

function useTicketMovieMeta(showtime) {
  const directBackdrop = showtime?.backdropUrl || null;
  const directPoster = showtime?.posterUrl || null;
  const normalizedTitle = showtime?.movieTitle?.trim().toLowerCase() || '';

  const catalogQuery = useQuery({
    queryKey: movieQueryKeys.list({ page: 1, pageSize: 100 }),
    queryFn: ({ signal }) => fetchPublicMovies({ page: 1, pageSize: 100 }, { signal }),
    enabled:
      !(directBackdrop && directPoster) &&
      Boolean(normalizedTitle) &&
      import.meta.env.MODE !== 'test',
    staleTime: 5 * 60_000,
    retry: false,
  });

  const movies = Array.isArray(catalogQuery.data?.data) ? catalogQuery.data.data : [];
  const matched = movies.find((movie) => movie?.title?.trim().toLowerCase() === normalizedTitle);

  const backdropUrl =
    directBackdrop ||
    (matched ? movieBackdrop(matched) || matched.posterUrl || null : null) ||
    directPoster;
  const posterUrl = directPoster || matched?.posterUrl || directBackdrop || null;
  const genres = Array.isArray(matched?.genres)
    ? matched.genres
        .map((g) => (typeof g === 'string' ? g : g?.name))
        .filter(Boolean)
        .join(', ')
    : '';
  const durationLabel = matched ? displayMovieDuration(matched) : '';
  const ageRating = matched?.ageRating || '';

  return {
    backdropUrl,
    posterUrl,
    genres,
    durationLabel: durationLabel === 'Chưa công bố' ? '' : durationLabel,
    ageRating,
  };
}

function TicketCard({ ticket }) {
  const [copied, setCopied] = useState(false);
  const [downloadNotice, setDownloadNotice] = useState('');
  const [bgFailed, setBgFailed] = useState(false);
  const [posterFailed, setPosterFailed] = useState(false);
  const statusMeta = getTicketStatusMeta(ticket.status);
  const { backdropUrl, posterUrl, genres, durationLabel, ageRating } = useTicketMovieMeta(
    ticket.showtime,
  );

  useEffect(() => {
    setBgFailed(false);
  }, [backdropUrl]);

  useEffect(() => {
    setPosterFailed(false);
  }, [posterUrl]);

  const qrMatrix = useMemo(() => {
    if (!ticket.qrToken) return null;
    try {
      return encodeQrMatrix(ticket.qrToken);
    } catch {
      return null;
    }
  }, [ticket.qrToken]);

  useEffect(() => {
    if (!copied) return undefined;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);

  useEffect(() => {
    if (!downloadNotice) return undefined;
    const timer = window.setTimeout(() => setDownloadNotice(''), 2500);
    return () => window.clearTimeout(timer);
  }, [downloadNotice]);

  async function handleCopyQrToken() {
    if (!ticket.qrToken || !navigator.clipboard) return;
    try {
      await navigator.clipboard.writeText(ticket.qrToken);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  function handleDownloadPng() {
    if (!qrMatrix) return;
    const ok = downloadQrAsPng(qrMatrix, ticket.ticketCode);
    setDownloadNotice(
      ok ? `Đã tải ảnh QR vé ${ticket.ticketCode}.` : 'Trình duyệt không hỗ trợ tải ảnh PNG.',
    );
  }

  function handleDownloadPdf() {
    if (!qrMatrix) return;
    try {
      const ok = downloadTicketPdf({
        ticket,
        qrMatrix,
        statusLabel: statusMeta.label,
        seatTypeLabel,
        dateLabel: formatVietnamDate(ticket.showtime.startAt, {
          weekday: 'long',
          day: '2-digit',
          month: '2-digit',
          year: 'numeric',
        }),
        clockLabel: formatVietnamClock(ticket.showtime.startAt),
        checkInWindowText,
        metaLine: movieSubMeta,
      });
      setDownloadNotice(
        ok ? `Đã tải vé PDF ${ticket.ticketCode}.` : 'Trình duyệt không hỗ trợ tải file PDF.',
      );
    } catch {
      setDownloadNotice('Không thể tạo file PDF lúc này.');
    }
  }

  function handlePrint() {
    if (typeof window !== 'undefined' && typeof window.print === 'function') {
      window.print();
    }
  }

  const seatTypeLabel = SEAT_TYPE_DISPLAY[ticket.seatType] ?? ticket.seatType;
  const ticketBadgeClass =
    ticket.status === 'VALID'
      ? 'inline-flex items-center gap-1.5 rounded-md border border-white/20 bg-white/[0.04] px-2.5 py-0.5 text-xs font-medium text-[#f6e7d2]/90'
      : ticket.status === 'CHECKED_IN'
        ? 'inline-flex items-center gap-1.5 rounded-md border border-white/15 bg-white/[0.03] px-2.5 py-0.5 text-xs font-medium text-[#f6e7d2]/70'
        : 'inline-flex items-center gap-1.5 rounded-md border border-[#ffb4ad]/35 bg-[#3a1216]/50 px-2.5 py-0.5 text-xs font-medium text-[#ffb4ad]';
  const BadgeIcon =
    ticket.status === 'VALID' ? Check : ticket.status === 'CHECKED_IN' ? CheckCircle2 : X;
  const checkInWindowText = formatCheckInWindow(ticket.showtime.startAt);
  const movieSubMeta = [
    genres,
    durationLabel,
    ageRating ? `Phân loại ${ageRating}` : '',
    `${ticket.ticketCode} · ${ticket.bookingCode}`,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <article
      aria-label={`Vé điện tử ${ticket.ticketCode}`}
      className="tv4-printable-ticket relative mx-auto w-full max-w-4xl overflow-hidden rounded-2xl border border-[var(--primary)]/35 bg-[#1b0e15] text-[#f6e7d2] shadow-2xl md:grid md:grid-cols-[minmax(0,1fr)_19rem] print:border-black print:shadow-none"
    >
      {/* Left Main Boarding-Pass Area */}
      <div className="relative flex flex-col justify-between gap-5 p-6 sm:p-7">
        {/* Subtle movie backdrop framed strictly inside the left main ticket stub */}
        {backdropUrl && !bgFailed && (
          <div
            aria-hidden="true"
            className="tv4-printable-ticket-backdrop pointer-events-none absolute inset-0 overflow-hidden"
          >
            <img
              data-testid="ticket-movie-backdrop"
              src={backdropUrl}
              alt=""
              aria-hidden="true"
              onError={() => setBgFailed(true)}
              className="h-full w-full scale-[1.04] object-cover object-[72%_22%] opacity-[0.42] brightness-[1.15] blur-[1.5px]"
            />
            <div
              className="absolute inset-0"
              style={{
                background:
                  'linear-gradient(90deg, rgba(22, 10, 16, 0.78) 0%, rgba(22, 10, 16, 0.36) 40%, rgba(22, 10, 16, 0.22) 72%, rgba(22, 10, 16, 0.68) 100%), linear-gradient(180deg, rgba(22, 10, 16, 0.28) 0%, rgba(22, 10, 16, 0.08) 45%, rgba(22, 10, 16, 0.58) 100%)',
              }}
            />
          </div>
        )}

        {/* Header: Mini Poster + Status Tag + Title + Meta */}
        <div className="relative z-10 flex items-start gap-4">
          {posterUrl && !posterFailed ? (
            <img
              src={posterUrl}
              alt={`Poster ${ticket.showtime.movieTitle}`}
              onError={() => setPosterFailed(true)}
              className="h-20 w-14 shrink-0 rounded-lg border border-white/15 object-cover shadow-md"
            />
          ) : (
            <span className="flex h-20 w-14 shrink-0 items-center justify-center rounded-lg border border-white/15 bg-[#361724]/85 text-[#eac46e]">
              <Ticket className="h-6 w-6" aria-hidden="true" />
            </span>
          )}

          <div className="min-w-0 flex-1 space-y-1.5">
            <span className={`tv4-ticket-badge ${ticketBadgeClass}`}>
              <BadgeIcon className="h-3 w-3 shrink-0 opacity-85" aria-hidden="true" />
              {statusMeta.label}
            </span>
            <h2
              className="font-sans text-2xl font-bold leading-tight tracking-tight text-[#fff8ee] sm:text-[1.75rem]"
              style={{ fontFamily: 'var(--font-sans)' }}
            >
              {ticket.showtime.movieTitle}
            </h2>
            <p className="tv4-ticket-muted text-xs leading-relaxed text-[#f6e7d2]/75">
              {movieSubMeta}
            </p>
          </div>
        </div>

        {/* Airy Hairline Metadata Grid */}
        <dl className="relative z-10 grid grid-cols-1 gap-x-8 gap-y-4 border-t border-white/12 pt-5 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-xs text-[#f6e7d2]/60">Ngày chiếu</dt>
            <dd className="mt-1 font-bold text-[#fff8ee]">
              {formatVietnamDate(ticket.showtime.startAt, {
                weekday: 'long',
                day: '2-digit',
                month: '2-digit',
                year: 'numeric',
              })}
            </dd>
          </div>

          <div>
            <dt className="text-xs text-[#f6e7d2]/60">Giờ chiếu</dt>
            <dd
              className="tv4-ticket-clock mt-0.5 font-sans text-2xl font-extrabold tabular-nums text-[#f5cf55]"
              style={{ fontFamily: 'var(--font-sans)' }}
            >
              {formatVietnamClock(ticket.showtime.startAt)}
            </dd>
          </div>

          <div>
            <dt className="text-xs text-[#f6e7d2]/60">Rạp & Phòng</dt>
            <dd className="mt-1 font-bold text-[#fff8ee]">
              {ticket.showtime.cinemaName} · {ticket.showtime.roomName}
            </dd>
          </div>

          <div>
            <dt className="text-xs text-[#f6e7d2]/60">Ghế</dt>
            <dd className="mt-1 flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center rounded-md border border-white/25 bg-black/30 px-2.5 py-1 font-mono text-sm font-extrabold text-[#fff8ee]">
                {ticket.seatCode}
              </span>
              <span className="text-xs text-[#f6e7d2]/70">{seatTypeLabel}</span>
            </dd>
          </div>
        </dl>

        {/* Subtle Dashed Callout Strip */}
        {ticket.checkedInAt ? (
          <div className="tv4-ticket-callout relative z-10 flex items-center gap-2 rounded-xl border border-dashed border-[#eac46e]/40 bg-black/25 px-4 py-2.5 text-xs text-[#f6e7d2]/90">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-[#eac46e]" aria-hidden="true" />
            <span>
              Đã check-in lúc:{' '}
              <strong className="font-bold tabular-nums text-[#fff8ee]">
                {formatVietnamTime(ticket.checkedInAt)}
              </strong>
            </span>
          </div>
        ) : checkInWindowText ? (
          <div className="tv4-ticket-callout relative z-10 rounded-xl border border-dashed border-white/20 bg-black/20 px-4 py-2.5 text-xs text-[#f6e7d2]/85">
            <strong className="font-bold text-[#fff8ee]">
              Giờ nhận khách: {checkInWindowText}.
            </strong>{' '}
            Bạn nên đến cửa rạp trong giờ nhận khách để kịp suất chiếu.
          </div>
        ) : null}

        {/* Bottom Token & Copy Row */}
        {ticket.qrToken && (
          <div className="relative z-10 space-y-2 pt-1">
            <p className="text-xs text-[#f6e7d2]/60">Mã xác thực check-in</p>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <code
                data-testid="ticket-qr-token"
                className="min-w-0 flex-1 overflow-x-auto rounded-lg border border-white/18 bg-black/30 px-3 py-2 font-mono text-xs font-semibold whitespace-nowrap text-[#f6e7d2] select-all"
              >
                {ticket.qrToken}
              </code>
              <Button
                type="button"
                variant="outline"
                onClick={handleCopyQrToken}
                className="shrink-0 whitespace-nowrap border-white/25 bg-black/25 px-3.5 text-xs text-[#fff8ee] hover:bg-white/10 print:hidden"
              >
                {copied ? (
                  <>
                    <Check
                      className="mr-1.5 h-3.5 w-3.5 shrink-0 text-[#eac46e]"
                      aria-hidden="true"
                    />
                    Đã sao chép mã QR
                  </>
                ) : (
                  <>
                    <Copy className="mr-1.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    Sao chép mã QR
                  </>
                )}
              </Button>
            </div>
            <p className="pt-0.5 text-[11px] text-[#f6e7d2]/60">
              Vui lòng không chia sẻ mã QR này cho người khác.
            </p>
          </div>
        )}

        {/* Perforation notch cutouts aligned on divider (desktop) */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -right-3 -top-3 z-20 hidden h-6 w-6 rounded-full border border-[var(--primary)]/35 md:block print:hidden"
          style={{ backgroundColor: 'var(--background)' }}
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-3 -right-3 z-20 hidden h-6 w-6 rounded-full border border-[var(--primary)]/35 md:block print:hidden"
          style={{ backgroundColor: 'var(--background)' }}
        />
      </div>

      {/* Right Unified Dark QR Stub */}
      <div className="tv4-printable-ticket-stub relative z-10 flex flex-col items-center justify-center gap-3.5 border-t border-dashed border-white/20 bg-[#160b11]/95 p-6 text-center md:border-l md:border-t-0">
        {ticket.qrToken ? (
          <>
            <RealTicketQr qrToken={ticket.qrToken} ticketCode={ticket.ticketCode} />

            <div className="space-y-1 px-1">
              <p className="text-xs leading-relaxed text-[#f6e7d2]/75">
                Đưa mã này cho nhân viên tại cửa soát vé.
              </p>
              <p className="text-xs font-semibold text-[#f6e7d2]/60">
                1 vé · Ghế {ticket.seatCode}
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-2 pt-1 print:hidden">
              <Button
                type="button"
                variant="primary"
                disabled={!qrMatrix}
                onClick={handleDownloadPdf}
                className="whitespace-nowrap px-3 text-xs"
              >
                <FileDown className="mr-1.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                Tải vé PDF
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={!qrMatrix}
                onClick={handleDownloadPng}
                className="whitespace-nowrap border-white/25 bg-black/25 px-3 text-xs text-[#fff8ee] hover:bg-white/10"
              >
                <Download className="mr-1.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                Tải ảnh QR
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={handlePrint}
                className="whitespace-nowrap px-3 text-xs text-[#f6e7d2]/85 hover:bg-white/10 hover:text-[#fff8ee]"
              >
                <Printer className="mr-1.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                In vé
              </Button>
            </div>

            {downloadNotice && (
              <p role="status" className="text-xs font-medium text-[#eac46e]">
                {downloadNotice}
              </p>
            )}
          </>
        ) : (
          <div className="flex flex-col items-center gap-2.5 py-6">
            <span className="flex h-12 w-12 items-center justify-center rounded-full bg-white/10">
              <ShieldAlert className="h-6 w-6 text-[#f6e7d2]/80" aria-hidden="true" />
            </span>
            <p className="text-sm font-bold text-[#fff8ee]">Mã QR không khả dụng</p>
            <p className="max-w-[15rem] text-xs leading-relaxed text-[#f6e7d2]/75">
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
    refetchInterval: (q) => (q.state.data?.status === 'VALID' ? 15000 : false),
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

  const guestSession = guestAccessMutation.variables;
  useEffect(() => {
    if (useCustomerLookup || !guestSession || guestTicket?.status !== 'VALID') return;
    const controller = new AbortController();
    const timer = setInterval(async () => {
      if (document.hidden) return;
      try {
        const data = await accessGuestTicket(guestSession.ticketCode, guestSession.values, {
          signal: controller.signal,
        });
        if (!controller.signal.aborted && isCurrentSession(guestSession)) setGuestTicket(data);
      } catch {
        if (!controller.signal.aborted) setGuestTicket(null);
      }
    }, 30000);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [guestTicket, guestSession, useCustomerLookup]);
  const activeTicket = useCustomerLookup ? customerTicketQuery.data : guestTicket;

  if (activeTicket) {
    return (
      <div className="flex flex-col gap-5">
        {activeTicket.refundStatus && activeTicket.refundStatus !== 'NONE' && (
          <p role="status">
            {getRefundStatusLabel(activeTicket.refundStatus, activeTicket.refundMethod)}
          </p>
        )}
        <TicketCard ticket={activeTicket} />
        <div className="flex justify-center print:hidden">
          <Button asChild variant="outline">
            <Link to={`/bookings/${activeTicket.bookingCode}`}>
              <ArrowLeft className="mr-1.5 h-4 w-4" aria-hidden="true" />
              Quay lại đơn đặt vé
            </Link>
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
    <Card className="mx-auto w-full max-w-2xl overflow-hidden rounded-2xl border border-[var(--primary)]/35 p-6 shadow-xl sm:p-8">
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
        className="flex flex-col gap-5"
      >
        <div className="border-b border-dashed border-[var(--border)] pb-4">
          <h2
            className="font-sans text-xl font-bold text-[var(--foreground)]"
            style={{ fontFamily: 'var(--font-sans)' }}
          >
            Xác minh quyền sở hữu vé
          </h2>
          <p className="mt-1 text-sm text-[var(--muted-foreground)]">
            Nhập mã đơn đặt vé và email đã dùng khi mua để mở vé điện tử.
          </p>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <Input
              label="Mã đơn đặt vé"
              type="text"
              placeholder="Ví dụ: CBK9F4K2M8"
              autoComplete="off"
              className="font-mono uppercase placeholder:normal-case"
              aria-invalid={Boolean(errors.bookingCode)}
              aria-describedby={errors.bookingCode ? 'guest-booking-code-error' : undefined}
              {...register('bookingCode')}
            />
            {errors.bookingCode?.message && (
              <p
                id="guest-booking-code-error"
                role="alert"
                className="mt-1.5 text-xs font-medium text-destructive"
              >
                {errors.bookingCode.message}
              </p>
            )}
          </div>

          <div>
            <Input
              label="Email đặt vé"
              type="email"
              placeholder="khachhang@example.com"
              autoComplete="email"
              aria-invalid={Boolean(errors.email)}
              aria-describedby={errors.email ? 'guest-email-error' : undefined}
              {...register('email')}
            />
            {errors.email?.message && (
              <p
                id="guest-email-error"
                role="alert"
                className="mt-1.5 text-xs font-medium text-destructive"
              >
                {errors.email.message}
              </p>
            )}
          </div>
        </div>

        {guestError && <ErrorState message={getTicketErrorMessage(guestError)} />}

        <div className="flex flex-wrap items-center gap-3 pt-1">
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
    </Card>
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
    <section className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-8">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] pb-4 print:hidden">
        <div>
          <p className="text-xs font-bold uppercase tracking-[0.18em] text-[var(--primary)]">
            Vé điện tử
          </p>
          <h1
            className="mt-1 font-sans text-3xl font-bold leading-[1.3] text-[var(--foreground)]"
            style={{ fontFamily: 'var(--font-sans)' }}
          >
            Chi tiết vé {normalizedTicketCode || rawTicketCode.toUpperCase()}
          </h1>
        </div>
        {accessToken && (
          <Button asChild variant="outline">
            <Link to="/account/bookings">
              <ArrowLeft className="mr-1.5 h-4 w-4" aria-hidden="true" />
              Lịch sử đặt vé
            </Link>
          </Button>
        )}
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
