import { Badge, Card } from '../../components/ui/feedback.jsx';
import { Input, Select } from '../../components/ui/fields.jsx';
import { Table } from '../../components/ui/table.jsx';
import {
  Armchair,
  ArrowDownLeft,
  ArrowUpRight,
  Banknote,
  CalendarClock,
  Clock,
  Film,
  PieChart as PieChartIcon,
  RotateCcw,
  Ticket,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { formatVietnamTime, formatVnd } from '../../lib/format.js';
import { Button } from '../../components/ui/button.jsx';
import { EmptyState, ErrorState, LoadingState } from '../../components/async-state.jsx';

const PIE_PALETTE = ['#f5b74a', '#38bdf8', '#34d399', '#f97316', '#a78bfa', '#fb7185', '#2dd4bf'];

const optionalId = z.union([z.literal(''), z.uuid()], {
  error: 'Chọn một giá trị trong danh sách hiện tại.',
});
const reportDate = z.iso.date({ error: 'Chọn một ngày hợp lệ.' });
const reportFilters = z.strictObject({
  from: reportDate,
  to: reportDate,
  movieId: optionalId,
  cinemaId: optionalId,
});
const filterFields = [
  { name: 'from', label: 'Từ ngày' },
  { name: 'to', label: 'Đến ngày' },
  {
    name: 'cinemaId',
    label: 'Rạp',
    unavailable: 'Rạp đã chọn không có trong danh sách hiện tại. Chọn lại rạp hoặc chọn Tất cả.',
  },
  {
    name: 'movieId',
    label: 'Phim',
    unavailable: 'Phim đã chọn không có trong danh sách hiện tại. Chọn lại phim hoặc chọn Tất cả.',
  },
];
const coreReadTime = z.iso.datetime();

function createFilterSchema(options) {
  return reportFilters.superRefine((values, ctx) => {
    if (values.from > values.to) {
      ctx.addIssue({
        code: 'custom',
        path: ['to'],
        message: 'Ngày kết thúc phải từ ngày bắt đầu trở đi.',
      });
    }
    if (Date.parse(values.to) - Date.parse(values.from) >= 31 * 86400000) {
      ctx.addIssue({
        code: 'custom',
        path: ['to'],
        message: 'Chọn tối đa 31 ngày, tính cả ngày bắt đầu.',
      });
    }
    for (const { name, unavailable } of filterFields) {
      if (
        options?.[name] &&
        unavailable &&
        values[name] &&
        !options[name].some((item) => item.id === values[name])
      ) {
        ctx.addIssue({ code: 'custom', path: [name], message: unavailable });
      }
    }
  });
}

const percent = (value) =>
  value === null
    ? 'Chưa xác định'
    : new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 1 }).format(value) + '%';

const today = () =>
  new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short' }).format(
    new Date(),
  );

function formatVnClock(isoString) {
  const dt = new Date(isoString);
  if (Number.isNaN(dt.getTime())) return '';
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(dt);
}

function formatVnShortDate(isoString) {
  const dt = new Date(isoString);
  if (Number.isNaN(dt.getTime())) return '';
  return new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    day: '2-digit',
    month: '2-digit',
  }).format(dt);
}

function MiniMoviePoster({ posterUrl, title }) {
  const [failed, setFailed] = useState(false);
  if (posterUrl && !failed) {
    return (
      <img
        src={posterUrl}
        alt={title}
        loading="lazy"
        onError={() => setFailed(true)}
        className="h-14 w-10 shrink-0 rounded border border-border bg-background object-cover"
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className="flex h-14 w-10 shrink-0 items-center justify-center rounded border border-border bg-background text-muted-foreground"
    >
      <Film className="h-4 w-4" />
    </span>
  );
}

function CashflowPanel({ cashflowSummary, netRevenueVnd }) {
  const rows = [
    {
      label: 'Đã thu',
      value: cashflowSummary.collectedVnd,
      sub: `${cashflowSummary.collectedCount} đơn xác nhận`,
      color: 'var(--success-foreground)',
      Icon: ArrowDownLeft,
    },
    {
      label: 'Chờ thu',
      value: cashflowSummary.pendingPaymentVnd,
      sub: `${cashflowSummary.pendingPaymentCount} đơn chờ thanh toán`,
      color: 'var(--warning-foreground, var(--primary))',
      Icon: Clock,
    },
    {
      label: 'Đã hoàn tiền',
      value: cashflowSummary.refundedVnd,
      sub: `${cashflowSummary.refundedCount} đơn đã hoàn`,
      color: 'var(--destructive)',
      Icon: ArrowUpRight,
    },
    {
      label: 'Chờ hoàn tiền',
      value: cashflowSummary.pendingRefundVnd,
      sub: `${cashflowSummary.pendingRefundCount} đơn đang xử lý hoàn`,
      color: 'var(--info-foreground)',
      Icon: RotateCcw,
    },
  ];

  const grossVolume = Math.max(
    1,
    cashflowSummary.collectedVnd +
      cashflowSummary.pendingPaymentVnd +
      cashflowSummary.refundedVnd +
      cashflowSummary.pendingRefundVnd,
  );

  return (
    <Card className="flex min-w-0 flex-col justify-between gap-4 p-5 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-bold text-foreground">Dòng tiền vận hành</h2>
          <p className="text-xs text-muted-foreground">
            Tổng hợp theo trạng thái thanh toán & hoàn tiền hiện hành trong cụm rạp.
          </p>
        </div>
        <div className="rounded-lg border border-primary/40 bg-primary/10 px-3.5 py-2 text-right">
          <p className="text-xs text-muted-foreground">Thực thu (đối soát kỳ)</p>
          <p className="text-lg font-extrabold tabular-nums text-primary">
            {formatVnd(netRevenueVnd)}
          </p>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        {rows.map(({ label, value, sub, color, Icon }) => {
          const share = Math.round((value / grossVolume) * 100);
          return (
            <div key={label} className="rounded-lg border border-border bg-background/40 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-muted-foreground">{label}</span>
                <Icon size={16} style={{ color }} aria-hidden="true" />
              </div>
              <p className="mt-1.5 text-lg font-bold tabular-nums text-foreground">
                {formatVnd(value)}
              </p>
              <div className="mt-2 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <span>{sub}</span>
                <span className="tabular-nums">{share}%</span>
              </div>
              <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-border/60">
                <div
                  className="h-full rounded-full"
                  style={{ width: `${Math.min(100, share)}%`, backgroundColor: color }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

function RevenuePiePanel({ byMovie, byCinema, cashflowSummary }) {
  const [mode, setMode] = useState('movie');

  const slices = useMemo(() => {
    if (mode === 'cashflow' && cashflowSummary) {
      return [
        { name: 'Đã thu', value: Math.max(0, cashflowSummary.collectedVnd) },
        { name: 'Chờ thu', value: Math.max(0, cashflowSummary.pendingPaymentVnd) },
        { name: 'Đã hoàn tiền', value: Math.max(0, cashflowSummary.refundedVnd) },
        { name: 'Chờ hoàn tiền', value: Math.max(0, cashflowSummary.pendingRefundVnd) },
      ].filter((s) => s.value > 0);
    }
    const source = mode === 'cinema' ? byCinema : byMovie;
    const positive = source
      .filter((item) => item.revenueVnd > 0)
      .sort((a, b) => b.revenueVnd - a.revenueVnd);
    if (positive.length <= 5) {
      return positive.map((item) => ({ name: item.label, value: item.revenueVnd }));
    }
    const top = positive.slice(0, 5).map((item) => ({ name: item.label, value: item.revenueVnd }));
    const rest = positive.slice(5).reduce((sum, item) => sum + item.revenueVnd, 0);
    return rest > 0 ? [...top, { name: 'Khác', value: rest }] : top;
  }, [byCinema, byMovie, cashflowSummary, mode]);

  const totalSlice = slices.reduce((sum, s) => sum + s.value, 0);

  return (
    <Card className="flex min-w-0 flex-col gap-4 p-5 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <PieChartIcon className="h-5 w-5 text-primary" aria-hidden="true" />
          <h2 className="text-lg font-bold text-foreground">Tỷ trọng doanh thu</h2>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {[
            ['movie', 'Phim'],
            ['cinema', 'Rạp'],
            ...(cashflowSummary ? [['cashflow', 'Dòng tiền']] : []),
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={mode === key}
              onClick={() => setMode(key)}
              className={`min-h-8 rounded-full border px-3 py-1 text-xs font-semibold transition-colors ${
                mode === key
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'border-border bg-background/50 text-foreground hover:border-primary/60'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {slices.length === 0 ? (
        <p className="py-10 text-center text-sm text-muted-foreground">
          Chưa có số liệu dương để vẽ biểu đồ tròn trong kỳ này.
        </p>
      ) : (
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] items-center gap-4 sm:grid-cols-[repeat(2,minmax(0,1fr))]">
          <div className="h-52 w-full min-w-0" aria-hidden="true">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={slices}
                  dataKey="value"
                  nameKey="name"
                  cx="50%"
                  cy="50%"
                  innerRadius={48}
                  outerRadius={78}
                  paddingAngle={2}
                  isAnimationActive={false}
                >
                  {slices.map((entry, idx) => (
                    <Cell key={entry.name} fill={PIE_PALETTE[idx % PIE_PALETTE.length]} />
                  ))}
                </Pie>
                <Tooltip
                  formatter={formatVnd}
                  contentStyle={{
                    background: 'var(--surface-elevated)',
                    color: 'var(--foreground)',
                    borderColor: 'var(--border)',
                  }}
                />
              </PieChart>
            </ResponsiveContainer>
          </div>
          <ul className="min-w-0 space-y-2 text-xs">
            {slices.map((slice, idx) => {
              const pct = totalSlice > 0 ? Math.round((slice.value / totalSlice) * 100) : 0;
              return (
                <li key={slice.name} className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-2">
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: PIE_PALETTE[idx % PIE_PALETTE.length] }}
                      aria-hidden="true"
                    />
                    <span className="wrap-anywhere font-medium text-foreground">{slice.name}</span>
                  </span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">{pct}%</span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </Card>
  );
}

function UpcomingShowtimesPanel({ upcomingShowtimes }) {
  return (
    <Card className="flex min-w-0 flex-col justify-between gap-4 p-5 md:p-6">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <CalendarClock className="h-5 w-5 text-primary" aria-hidden="true" />
          <h2 className="text-lg font-bold text-foreground">Suất chiếu sắp tới</h2>
        </div>
        <Link to="/manager/showtimes" className="text-xs font-semibold text-primary underline">
          Mở lịch chiếu
        </Link>
      </div>

      {upcomingShowtimes.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          Chưa có suất chiếu sắp diễn ra đang mở bán.
        </p>
      ) : (
        <ul className="divide-y divide-border text-sm">
          {upcomingShowtimes.map((st) => (
            <li key={st.id} className="flex items-center justify-between gap-3 py-2.5">
              <div className="flex min-w-0 items-center gap-3">
                <div className="shrink-0 rounded-md border border-primary/40 bg-primary/10 px-2.5 py-1 text-center tabular-nums">
                  <p className="text-sm font-extrabold leading-tight text-primary">
                    {formatVnClock(st.startAt)}
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    {formatVnShortDate(st.startAt)}
                  </p>
                </div>
                <div className="min-w-0">
                  <p className="truncate font-semibold text-foreground">{st.movieTitle}</p>
                  {st.cinemaName && (
                    <p className="truncate text-xs text-muted-foreground">{st.cinemaName}</p>
                  )}
                </div>
              </div>
              <Badge className="shrink-0 text-[11px]">{st.format}</Badge>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function Breakdown({ title, items, movieMediaMap = null }) {
  const showPosters = Boolean(movieMediaMap);
  return (
    <Card className="min-w-0 md:p-6">
      <p className="mb-2 text-small text-muted-foreground md:hidden">
        Cuộn ngang để xem đủ các cột.
      </p>
      <Table label={title} className="min-w-[34rem] text-right">
        <caption className="mb-4 text-left text-lg font-bold">{title}</caption>
        <thead>
          <tr>
            {['Tên', 'Vé bán theo ngày chiếu', 'Lấp đầy theo ngày chiếu', 'Doanh thu thuần'].map(
              (name) => (
                <th key={name} scope="col" className="px-3 py-2 first:text-left">
                  {name}
                </th>
              ),
            )}
          </tr>
        </thead>
        <tbody>
          {items.map((row) => {
            const media = showPosters ? movieMediaMap[row.id] : null;
            return (
              <tr className="border-t border-border" key={row.id}>
                <th className="px-3 py-3 text-left" scope="row">
                  {showPosters ? (
                    <div className="flex items-center gap-3">
                      <MiniMoviePoster posterUrl={media?.posterUrl} title={row.label} />
                      <div className="min-w-0">
                        <p className="font-semibold text-foreground">{row.label}</p>
                        {media?.ageRating && (
                          <Badge className="mt-1 text-[10px]">{media.ageRating}</Badge>
                        )}
                      </div>
                    </div>
                  ) : (
                    row.label
                  )}
                </th>
                <td className="px-3 py-3 font-medium tabular-nums">{row.sold}</td>
                <td className="px-3 py-3 tabular-nums">{percent(row.occupancyPercent)}</td>
                <td className="whitespace-nowrap px-3 py-3 font-semibold tabular-nums">
                  {formatVnd(row.revenueVnd)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </Table>
    </Card>
  );
}

function Results({
  report,
  cashflowSummary,
  activeShowtimesCount,
  upcomingShowtimes,
  movieMediaMap,
}) {
  const { totals, byMovie, byCinema, daily } = report;
  const sortedMovies = useMemo(
    () => [...byMovie].sort((a, b) => b.revenueVnd - a.revenueVnd || b.sold - a.sold),
    [byMovie],
  );
  if (!byMovie.length && !byCinema.length && !daily.length)
    return <EmptyState title="Chưa có dữ liệu trong khoảng ngày này" />;
  const avgTicketVnd = totals.sold > 0 ? Math.round(totals.revenueVnd / totals.sold) : null;

  const kpiCards = [
    ['Doanh thu thuần', formatVnd(totals.revenueVnd), Banknote],
    ['Vé bán theo ngày chiếu', totals.sold, Ticket],
    ['Tỷ lệ lấp đầy theo ngày chiếu', percent(totals.occupancyPercent), Armchair],
    ...(activeShowtimesCount !== null
      ? [['Suất đang mở bán', activeShowtimesCount, CalendarClock]]
      : []),
    ...(avgTicketVnd !== null
      ? [['Giá trị trung bình / vé', formatVnd(avgTicketVnd), TrendingUp]]
      : []),
  ];

  const showPieChart = byMovie.length > 0 || byCinema.length > 0 || Boolean(cashflowSummary);

  return (
    <div className="space-y-5">
      <dl
        className={`grid gap-4 sm:grid-cols-2 ${
          kpiCards.length >= 5
            ? 'lg:grid-cols-5'
            : kpiCards.length === 4
              ? 'lg:grid-cols-4'
              : 'md:grid-cols-3'
        }`}
      >
        {kpiCards.map(([label, value, Icon]) => (
          <Card key={label} className="min-w-0 p-5">
            <dt className="flex items-center justify-between gap-2 text-small text-muted-foreground">
              <span>{label}</span>
              <Icon size={19} className="shrink-0 text-primary" aria-hidden="true" />
            </dt>
            <dd className="mt-2 wrap-anywhere text-2xl font-extrabold tabular-nums">{value}</dd>
          </Card>
        ))}
      </dl>

      {(cashflowSummary || showPieChart) && (
        <div
          className={`grid gap-5 ${
            cashflowSummary && showPieChart ? 'lg:grid-cols-12' : 'grid-cols-1'
          }`}
        >
          {cashflowSummary && (
            <div className={showPieChart ? 'min-w-0 lg:col-span-7' : 'min-w-0'}>
              <CashflowPanel cashflowSummary={cashflowSummary} netRevenueVnd={totals.revenueVnd} />
            </div>
          )}
          {showPieChart && (
            <div className={cashflowSummary ? 'min-w-0 lg:col-span-5' : 'min-w-0'}>
              <RevenuePiePanel
                byMovie={byMovie}
                byCinema={byCinema}
                cashflowSummary={cashflowSummary}
              />
            </div>
          )}
        </div>
      )}

      {(daily.length > 0 || (upcomingShowtimes && upcomingShowtimes.length > 0)) && (
        <div
          className={`grid gap-5 ${
            daily.length > 0 && upcomingShowtimes?.length > 0 ? 'lg:grid-cols-12' : 'grid-cols-1'
          }`}
        >
          {!!daily.length && (
            <div className={upcomingShowtimes?.length > 0 ? 'min-w-0 lg:col-span-8' : 'min-w-0'}>
              <Card className="min-w-0 overflow-x-clip md:p-6">
                <div className="mb-4 flex items-center justify-between gap-2">
                  <h2 className="text-lg font-bold">Thu trừ hoàn theo ngày giao dịch</h2>
                  <Wallet className="h-5 w-5 text-primary" aria-hidden="true" />
                </div>
                <div className="h-64" aria-hidden="true">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart accessibilityLayer={false} data={daily}>
                      <CartesianGrid vertical={false} stroke="var(--border)" />
                      <XAxis
                        tickFormatter={(day) => day.slice(5).split('-').reverse().join('/')}
                        dataKey="day"
                        tick={{ fill: 'var(--muted-foreground)' }}
                      />
                      <YAxis
                        width={90}
                        domain={['auto', 'auto']}
                        tick={{ fill: 'var(--muted-foreground)' }}
                        tickFormatter={(value) =>
                          new Intl.NumberFormat('vi-VN', { notation: 'compact' }).format(value)
                        }
                      />
                      <Tooltip
                        formatter={formatVnd}
                        contentStyle={{
                          background: 'var(--surface-elevated)',
                          color: 'var(--foreground)',
                          borderColor: 'var(--border)',
                        }}
                        labelStyle={{ color: 'var(--foreground)' }}
                        itemStyle={{ color: 'var(--foreground)' }}
                      />
                      <ReferenceLine
                        y={0}
                        stroke="var(--muted-foreground)"
                        ifOverflow="extendDomain"
                      />
                      <Bar
                        dataKey="revenueVnd"
                        name="Doanh thu thuần"
                        fill="var(--primary)"
                        radius={[4, 4, 0, 0]}
                        isAnimationActive={false}
                      />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                <details className="border-t border-border pt-2">
                  <summary className="min-h-11 cursor-pointer rounded-lg py-2 font-semibold text-primary">
                    Xem số liệu từng ngày
                  </summary>
                  <p className="mb-2 text-small text-muted-foreground md:hidden">
                    Cuộn ngang để xem đủ các cột.
                  </p>
                  <Table
                    label="Số liệu từng ngày"
                    className="min-w-[34rem] text-right tabular-nums"
                  >
                    <caption className="sr-only">Số liệu theo ngày, giờ Việt Nam</caption>
                    <thead>
                      <tr>
                        {[
                          'Ngày',
                          'Doanh thu theo ngày giao dịch',
                          'Vé bán theo ngày chiếu',
                          'Lấp đầy theo ngày chiếu',
                        ].map((label) => (
                          <th key={label} scope="col" className="px-3 py-2 first:text-left">
                            {label}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {daily.map((row) => (
                        <tr key={row.day} className="border-t border-border">
                          <th scope="row" className="whitespace-nowrap px-3 py-2 text-left">
                            {row.day}
                          </th>
                          <td className="whitespace-nowrap px-3 py-2">
                            {formatVnd(row.revenueVnd)}
                          </td>
                          <td className="px-3 py-2">{row.sold}</td>
                          <td className="px-3 py-2">{percent(row.occupancyPercent)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </Table>
                </details>
              </Card>
            </div>
          )}

          {upcomingShowtimes && upcomingShowtimes.length > 0 && (
            <div className={daily.length > 0 ? 'min-w-0 lg:col-span-4' : 'min-w-0'}>
              <UpcomingShowtimesPanel upcomingShowtimes={upcomingShowtimes} />
            </div>
          )}
        </div>
      )}

      {(sortedMovies.length > 0 || byCinema.length > 0) && (
        <div
          className={`grid gap-5 ${
            sortedMovies.length > 0 && byCinema.length > 0 ? 'xl:grid-cols-12' : 'grid-cols-1'
          }`}
        >
          {sortedMovies.length > 0 && (
            <div className={byCinema.length > 0 ? 'min-w-0 xl:col-span-7' : 'min-w-0'}>
              <Breakdown
                title="Phim bán chạy (Theo phim)"
                items={sortedMovies}
                movieMediaMap={movieMediaMap}
              />
            </div>
          )}
          {byCinema.length > 0 && (
            <div className={sortedMovies.length > 0 ? 'min-w-0 xl:col-span-5' : 'min-w-0'}>
              <Breakdown title="Theo rạp" items={byCinema} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function ReportFilters({
  schema,
  options,
  values,
  appliedErrors,
  apply,
  refreshing,
  suggestionsOnly,
}) {
  const formId = useId();
  const { control, handleSubmit } = useForm({ resolver: zodResolver(schema), values });
  return (
    <form
      noValidate
      className="grid items-start gap-3 md:grid-cols-2 lg:grid-cols-[1fr_1fr_1fr_1fr_auto]"
      onSubmit={handleSubmit(apply)}
    >
      {filterFields.map(({ name, label }) => {
        const fieldId = formId + '-' + name;
        const choices = options[name];
        return (
          <Controller
            key={name}
            name={name}
            control={control}
            render={({ field, fieldState }) => {
              const issue = fieldState.error?.message ?? appliedErrors[name]?.[0];
              const controlProps = {
                ...field,
                id: fieldId,
                error: issue,
                label,
              };
              const unmatched =
                choices && field.value && !choices.some((item) => item.id === field.value);
              return (
                <div className="min-w-0 text-sm">
                  {choices ? (
                    <Select {...controlProps}>
                      {unmatched && (
                        <option value={field.value} disabled={!suggestionsOnly[name]}>
                          {suggestionsOnly[name]
                            ? name === 'cinemaId'
                              ? 'Bộ lọc rạp đã chọn'
                              : 'Bộ lọc đã chọn (chưa có số liệu trong kỳ)'
                            : 'Lựa chọn hiện không khả dụng'}
                        </option>
                      )}
                      <option value="">Tất cả</option>
                      {choices.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.name}
                        </option>
                      ))}
                    </Select>
                  ) : (
                    <Input {...controlProps} type="date" required />
                  )}
                </div>
              );
            }}
          />
        );
      })}
      <Button
        className="min-h-11 md:col-span-2 lg:col-span-1 lg:mt-6"
        type="submit"
        loading={refreshing}
      >
        {refreshing ? 'Đang cập nhật…' : 'Xem báo cáo'}
      </Button>
    </form>
  );
}

function useReport(scopeKey, loadReport, filters, enabled) {
  return useQuery({
    enabled,
    queryKey: enabled ? ['reports', scopeKey, filters] : ['reports', 'disabled'],
    retry: false,
    gcTime: 0,
    placeholderData: undefined,
    queryFn: ({ signal }) => loadReport(filters, signal),
  });
}

function ReportContent({
  report,
  cashflowSummary,
  activeShowtimesCount,
  upcomingShowtimes,
  movieMediaMap,
}) {
  if (report.isPending) return <LoadingState />;
  if (report.isError) {
    return (
      <ErrorState
        message={
          {
            401: 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.',
            403: 'Bạn không có quyền xem báo cáo.',
            404: 'Không tìm thấy dữ liệu trong phạm vi được phép.',
            400: 'Kiểm tra lại khoảng ngày và bộ lọc.',
            429: 'Bạn đã gửi quá nhiều yêu cầu. Vui lòng chờ một lát rồi thử lại.',
          }[report.error.status] ?? 'Chưa thể đối soát dữ liệu báo cáo.'
        }
        onRetry={() => report.refetch()}
      />
    );
  }

  const coreReadAt = coreReadTime.safeParse(report.data.metadata?.coreReadAt);
  const readTime =
    coreReadAt.success && Number.isFinite(Date.parse(coreReadAt.data)) ? coreReadAt.data : null;
  return (
    <>
      {readTime && (
        <p className="text-sm text-muted-foreground">
          Core đọc dữ liệu lúc <time dateTime={readTime}>{formatVietnamTime(readTime)}</time> (giờ
          Việt Nam).
        </p>
      )}
      <Results
        report={report.data}
        cashflowSummary={cashflowSummary}
        activeShowtimesCount={activeShowtimesCount}
        upcomingShowtimes={upcomingShowtimes}
        movieMediaMap={movieMediaMap}
      />
    </>
  );
}

function choices(rows) {
  return rows?.map(({ id, label }) => ({ id, name: label })) ?? [];
}

export function ReportsDashboard({
  scopeKey,
  loadReport,
  cinemas,
  movies,
  discoverOptions = false,
  cashflowSummary = null,
  activeShowtimesCount = null,
  upcomingShowtimes = [],
  movieMediaMap = null,
}) {
  const [params, setParams] = useSearchParams();
  const date = today();
  const values = {
    from: params.get('from') ?? date,
    to: params.get('to') ?? date,
    cinemaId: params.get('cinemaId') ?? '',
    movieId: params.get('movieId') ?? '',
  };
  const available = Boolean(scopeKey && loadReport);
  const dates = { from: values.from, to: values.to };
  // Use the same scoped overview for filter choices and the unfiltered report.
  const valid = createFilterSchema().safeParse({ ...values, cinemaId: '', movieId: '' }).success;
  const discover = available && discoverOptions && valid;
  const overview = useReport(scopeKey, loadReport, dates, discover);
  const waiting = discover && !overview.isSuccess;
  const options = {
    cinemaId: cinemas ?? choices(overview.data?.byCinema),
    movieId: movies ?? choices(overview.data?.byMovie),
  };
  // Breakdown rows are scoped suggestions, never a complete permission inventory.
  const schema = createFilterSchema(
    waiting
      ? undefined
      : {
          cinemaId: discoverOptions ? undefined : options.cinemaId,
          movieId: movies ?? (discoverOptions ? undefined : options.movieId),
        },
  );
  const parsed = schema.safeParse(values);
  const filters = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== ''));
  const unfiltered = discover && !values.movieId && !values.cinemaId;
  const filtered = useReport(
    scopeKey,
    loadReport,
    filters,
    available && !waiting && !unfiltered && parsed.success,
  );
  const current = unfiltered ? overview : filtered;
  function apply(next) {
    const sameFilters = filterFields.every(({ name }) => next[name] === values[name]);
    if (sameFilters && available && !waiting && parsed.success) {
      return current.refetch({ cancelRefetch: false });
    }
    setParams(new URLSearchParams(next));
  }
  const appliedErrors = waiting || parsed.success ? {} : z.flattenError(parsed.error).fieldErrors;

  return (
    <section className="space-y-5 [&_button]:min-h-11">
      <header>
        <h1 className="font-display text-2xl font-bold leading-[1.35] md:text-3xl">
          Báo cáo kinh doanh
        </h1>
        <p className="mt-2 text-muted-foreground">
          Doanh thu tính theo ngày thu và hoàn tiền. Vé bán và tỷ lệ lấp đầy tính theo ngày chiếu,
          giờ Việt Nam.
        </p>
        <p className="mt-2 text-sm text-muted-foreground">
          Báo cáo phục vụ vận hành. Core và Payment có thể cập nhật ở các thời điểm khác nhau. Dùng
          sổ tài chính đã chốt để đối soát cuối kỳ.
        </p>
      </header>
      <Card>
        <ReportFilters
          key={scopeKey ?? 'unavailable'}
          schema={schema}
          options={options}
          values={values}
          appliedErrors={appliedErrors}
          apply={apply}
          refreshing={current.isRefetching}
          suggestionsOnly={{
            cinemaId: discoverOptions,
            movieId: discoverOptions && !movies,
          }}
        />
      </Card>
      {!available ? (
        <ErrorState message="Báo cáo chưa khả dụng trong phiên làm việc này." />
      ) : waiting ? (
        <ReportContent
          report={overview}
          cashflowSummary={cashflowSummary}
          activeShowtimesCount={activeShowtimesCount}
          upcomingShowtimes={upcomingShowtimes}
          movieMediaMap={movieMediaMap}
        />
      ) : !parsed.success ? (
        <p className="text-sm text-muted-foreground">
          Điều chỉnh bộ lọc rồi bấm Xem báo cáo để tải dữ liệu.
        </p>
      ) : (
        <ReportContent
          report={current}
          cashflowSummary={cashflowSummary}
          activeShowtimesCount={activeShowtimesCount}
          upcomingShowtimes={upcomingShowtimes}
          movieMediaMap={movieMediaMap}
        />
      )}
    </section>
  );
}
