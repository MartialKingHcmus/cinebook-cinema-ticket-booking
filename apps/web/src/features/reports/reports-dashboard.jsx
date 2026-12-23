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
    <div className="overflow-x-auto rounded-xl border border-border bg-surface p-4">
      <table className="w-full text-right text-sm">
        <caption className="mb-4 text-left text-lg font-semibold">{title}</caption>
        <thead>
          <tr>
            {['Tên', 'Vé bán', 'Lấp đầy', 'Doanh thu thuần'].map((name) => (
              <th key={name} scope="col" className="px-3 py-2 first:text-left">
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {items.map((row) => (
            <tr className="border-t border-border" key={row.id}>
              <th className="px-3 py-3 text-left" scope="row">
                {row.label}
              </th>
              <td>{row.sold}</td>
              <td>{percent(row.occupancyPercent)}</td>
              <td className="whitespace-nowrap px-3">{formatVnd(row.revenueVnd)}</td>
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
      <dl className="grid gap-3 md:grid-cols-3">
        {[
          ['Doanh thu thuần', formatVnd(totals.revenueVnd)],
          ['Vé bán', totals.sold],
          ['Tỷ lệ lấp đầy', percent(totals.occupancyPercent)],
        ].map(([label, value]) => (
          <div key={label} className="rounded-xl border border-border bg-surface p-5">
            <dt className="text-sm text-muted">{label}</dt>
            <dd className="mt-2 break-words text-2xl font-bold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {!!daily.length && (
        <section className="rounded-xl border border-border bg-surface p-5">
          <h2 className="mb-4 text-lg font-semibold">Thu trừ hoàn theo ngày giao dịch</h2>
          <div className="h-64" aria-hidden="true">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={daily}>
                <CartesianGrid vertical={false} stroke="var(--border)" />
                <XAxis dataKey="day" />
                <YAxis
                  width={90}
                  tickFormatter={(value) =>
                    new Intl.NumberFormat('vi-VN', { notation: 'compact' }).format(value)
                  }
                />
                <Tooltip formatter={formatVnd} />
                <ReferenceLine y={0} stroke="var(--muted)" />
                <Bar
                  dataKey="revenueVnd"
                  name="Doanh thu thuần"
                  fill="var(--primary)"
                  isAnimationActive={false}
                />
              </BarChart>
            </ResponsiveContainer>
          </div>
          <details>
            <summary className="cursor-pointer text-primary">Xem số liệu từng ngày</summary>
            <dl>
              {daily.map((row) => (
                <div key={row.day} className="flex justify-between py-1">
                  <dt>{row.day}</dt>
                  <dd>{formatVnd(row.revenueVnd)}</dd>
                </div>
              ))}
            </dl>
          </details>
        </section>
      )}
      <Breakdown title="Theo phim" items={byMovie} />
      <Breakdown title="Theo rạp" items={byCinema} />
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
  const style = 'mt-1 w-full rounded-lg border border-border bg-surface px-3 py-2 text-foreground';
  return (
    <section className="space-y-5">
      <header>
        <h1 className="text-2xl font-bold">Báo cáo kinh doanh</h1>
        <p className="text-muted">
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
        <Button type="submit">Xem báo cáo</Button>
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
