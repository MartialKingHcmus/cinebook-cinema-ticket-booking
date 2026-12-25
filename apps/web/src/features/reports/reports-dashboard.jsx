import { useSearchParams } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
  ReferenceLine,
} from 'recharts';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { formatVnd } from '../../lib/format.js';
import { Button } from '../../components/ui/button.jsx';
import { LoadingState, ErrorState, EmptyState } from '../../components/async-state.jsx';

const optionalId = z.union([z.literal(''), z.uuid()]);
const filter = z
  .strictObject({ from: z.iso.date(), to: z.iso.date(), movieId: optionalId, cinemaId: optionalId })
  .refine((v) => v.from <= v.to, {
    path: ['to'],
    message: 'Ngày kết thúc phải từ ngày bắt đầu trở đi.',
  });
const percent = (value) =>
  value === null
    ? 'Chưa xác định'
    : new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 1 }).format(value) + '%';
const today = () =>
  new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short' }).format(
    new Date(),
  );
function Breakdown({ title, items }) {
  return (
    <div
      aria-label={title}
      role="region"
      tabIndex={0}
      className="overflow-x-auto rounded-xl border border-border bg-surface p-4 md:p-6"
    >
      <table className="w-full text-right text-sm">
        <caption className="mb-4 text-left text-lg font-semibold">{title}</caption>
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
          {items.map((row) => (
            <tr className="border-t border-border" key={row.id}>
              <th className="px-3 py-3 text-left" scope="row">
                {row.label}
              </th>
              <td className="px-3 py-3 tabular-nums">{row.sold}</td>
              <td className="px-3 py-3 tabular-nums">{percent(row.occupancyPercent)}</td>
              <td className="whitespace-nowrap px-3 py-3 tabular-nums">
                {formatVnd(row.revenueVnd)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
function Results({ report }) {
  const { totals, byMovie, byCinema, daily } = report;
  if (!byMovie.length && !byCinema.length && !daily.length)
    return <EmptyState title="Chưa có dữ liệu trong khoảng ngày này" />;
  return (
    <>
      <dl className="grid gap-4 md:grid-cols-3">
        {[
          ['Doanh thu thuần', formatVnd(totals.revenueVnd)],
          ['Vé bán theo ngày chiếu', totals.sold],
          ['Tỷ lệ lấp đầy theo ngày chiếu', percent(totals.occupancyPercent)],
        ].map(([label, value]) => (
          <div key={label} className="rounded-xl border border-border bg-surface p-5">
            <dt className="text-sm text-muted-foreground">{label}</dt>
            <dd className="mt-2 break-words text-2xl font-bold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {!!daily.length && (
        <section className="min-w-0 rounded-xl border border-border bg-surface p-4 md:p-6">
          <h2 className="mb-4 text-lg font-semibold">Thu trừ hoàn theo ngày giao dịch</h2>
          <div className="h-64" aria-hidden="true">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart accessibilityLayer={false} data={daily}>
                <CartesianGrid vertical={false} stroke="var(--border)" />
                <XAxis dataKey="day" tick={{ fill: 'var(--muted-foreground)' }} />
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
                <ReferenceLine y={0} stroke="var(--muted-foreground)" ifOverflow="extendDomain" />
                <Bar
                  dataKey="revenueVnd"
                  name="Doanh thu thuần"
                  fill="var(--primary)"
                  isAnimationActive={false}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <details className="border-t border-border pt-2">
            <summary className="min-h-11 cursor-pointer rounded-lg py-2 font-semibold text-primary">
              Xem số liệu từng ngày
            </summary>
            <div
              className="overflow-x-auto"
              role="region"
              aria-label="Số liệu từng ngày"
              tabIndex={0}
            >
              <table className="w-full text-right text-sm tabular-nums">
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
                      <td className="whitespace-nowrap px-3 py-2">{formatVnd(row.revenueVnd)}</td>
                      <td className="px-3 py-2">{row.sold}</td>
                      <td className="px-3 py-2">{percent(row.occupancyPercent)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </section>
      )}
      {byMovie.length > 0 && <Breakdown title="Theo phim" items={byMovie} />}
      {byCinema.length > 0 && <Breakdown title="Theo rạp" items={byCinema} />}
    </>
  );
}

// TV1 supplies a non-secret session/scope identifier and the approved Core client.
export function ReportsDashboard({ scopeKey, loadReport, cinemas = [], movies = [] }) {
  const [params, setParams] = useSearchParams();
  const date = today();
  const values = {
    from: params.get('from') ?? date,
    to: params.get('to') ?? date,
    cinemaId: params.get('cinemaId') ?? '',
    movieId: params.get('movieId') ?? '',
  };
  const parsed = filter.safeParse(values);
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm({ resolver: zodResolver(filter), values });
  const enabled = Boolean(scopeKey && loadReport && parsed.success);
  const report = useQuery({
    queryKey: ['reports', scopeKey, values],
    enabled,
    retry: false,
    gcTime: 0,
    queryFn: ({ signal }) =>
      loadReport(Object.fromEntries(Object.entries(parsed.data).filter(([, v]) => v)), signal),
  });
  const fields = [
    ['from', 'Từ ngày'],
    ['to', 'Đến ngày'],
    ['cinemaId', 'Rạp', cinemas],
    ['movieId', 'Phim', movies],
  ];
  const style =
    'mt-1 min-h-11 w-full min-w-0 rounded-lg border border-border-interactive bg-surface px-3 py-2 text-foreground';
  return (
    <section className="space-y-5">
      <header>
        <h1 className="text-2xl font-bold">Báo cáo kinh doanh</h1>
        <p className="mt-2 text-muted-foreground">
          Doanh thu tính theo ngày thu và hoàn tiền. Vé bán và tỷ lệ lấp đầy tính theo ngày chiếu,
          giờ Việt Nam.
        </p>
      </header>
      <form
        className="grid items-end gap-3 md:grid-cols-2 lg:grid-cols-[1fr_1fr_1fr_1fr_auto]"
        onSubmit={handleSubmit((v) => setParams(new URLSearchParams(v)))}
      >
        {fields.map(([name, label, options]) => (
          <label key={name} className="min-w-0 text-sm font-medium">
            {label}
            {options ? (
              <select className={style} {...register(name)}>
                <option value="">Tất cả</option>
                {options.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            ) : (
              <input type="date" className={style} {...register(name)} required />
            )}
            {errors[name] && (
              <span role="alert" className="text-destructive">
                {name === 'to' ? errors[name].message : 'Giá trị không hợp lệ'}
              </span>
            )}
          </label>
        ))}
        <Button className="min-h-11" type="submit">
          Xem báo cáo
        </Button>
      </form>
      {!enabled ? (
        <ErrorState message="Kiểm tra bộ lọc và quyền truy cập báo cáo." />
      ) : report.isError ? (
        <ErrorState message="Chưa thể đối soát dữ liệu báo cáo." onRetry={() => report.refetch()} />
      ) : report.isPending ? (
        <LoadingState />
      ) : (
        <Results report={report.data} />
      )}
    </section>
  );
}
