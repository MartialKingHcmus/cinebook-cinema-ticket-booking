import { useId } from 'react';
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
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { formatVietnamTime, formatVnd } from '../../lib/format.js';
import { Button } from '../../components/ui/button.jsx';
import { LoadingState, ErrorState, EmptyState } from '../../components/async-state.jsx';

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
const reportDateRange = z.strictObject({ from: reportDate, to: reportDate });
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
    } else {
      const fromDay = Date.parse(values.from + 'T00:00:00Z');
      const toDay = Date.parse(values.to + 'T00:00:00Z');
      const inclusiveDays = (toDay - fromDay) / 86_400_000 + 1;
      if (Number.isFinite(inclusiveDays) && inclusiveDays > 31) {
        ctx.addIssue({
          code: 'custom',
          path: ['to'],
          message: 'Khoảng thời gian báo cáo không được vượt quá 31 ngày.',
        });
      }
    }
    for (const { name, unavailable } of filterFields) {
      if (
        unavailable &&
        values[name] &&
        options[name] &&
        !options[name].some((item) => item.id === values[name])
      ) {
        ctx.addIssue({ code: 'custom', path: [name], message: unavailable });
      }
    }
  });
}
function isValidDateRange(values) {
  if (!reportDateRange.safeParse(values).success || values.from > values.to) return false;
  const fromDay = Date.parse(values.from + 'T00:00:00Z');
  const toDay = Date.parse(values.to + 'T00:00:00Z');
  const inclusiveDays = (toDay - fromDay) / 86_400_000 + 1;
  return Number.isFinite(inclusiveDays) && inclusiveDays >= 1 && inclusiveDays <= 31;
}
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

function ReportFilters({ schema, options, values, appliedErrors, apply, cinemaSuggestionsOnly }) {
  const formId = useId();
  const { control, handleSubmit } = useForm({ resolver: zodResolver(schema), values });
  const controlStyle =
    'mt-1 min-h-11 w-full min-w-0 rounded-lg border border-border-interactive bg-surface px-3 py-2 text-foreground';
  return (
    <form
      noValidate
      className="grid items-start gap-3 md:grid-cols-2 lg:grid-cols-[1fr_1fr_1fr_1fr_auto]"
      onSubmit={handleSubmit(apply)}
    >
      {filterFields.map(({ name, label }) => {
        const fieldId = formId + '-' + name;
        const errorId = fieldId + '-error';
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
                className: controlStyle,
                'aria-invalid': issue ? true : undefined,
                'aria-describedby': issue ? errorId : undefined,
              };
              const unmatched =
                choices && field.value && !choices.some((item) => item.id === field.value);
              return (
                <div className="min-w-0 text-sm">
                  <label htmlFor={fieldId} className="font-medium">
                    {label}
                  </label>
                  {choices ? (
                    <select {...controlProps}>
                      {unmatched && (
                        <option
                          value={field.value}
                          disabled={name !== 'cinemaId' || !cinemaSuggestionsOnly}
                        >
                          {name === 'cinemaId' && cinemaSuggestionsOnly
                            ? 'Rạp đã chọn (chưa có số liệu trong danh sách gợi ý)'
                            : 'Lựa chọn hiện không khả dụng'}
                        </option>
                      )}
                      <option value="">Tất cả</option>
                      {choices.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input {...controlProps} type="date" required />
                  )}
                  {issue && (
                    <p id={errorId} role="alert" className="mt-1 text-destructive">
                      {issue}
                    </p>
                  )}
                </div>
              );
            }}
          />
        );
      })}
      <Button className="min-h-11 lg:mt-6" type="submit">
        Xem báo cáo
      </Button>
    </form>
  );
}

function ScopedReport({ scopeKey, loadReport, filters, initialReport }) {
  const report = useQuery({
    queryKey: ['reports', scopeKey, filters],
    enabled: initialReport === undefined,
    retry: false,
    gcTime: 0,
    placeholderData: undefined,
    queryFn: ({ signal }) => loadReport(filters, signal),
  });

  const data = initialReport ?? report.data;
  if (data === undefined && report.isPending) return <LoadingState />;
  if (data === undefined && report.isError) {
    return (
      <ErrorState message="Chưa thể đối soát dữ liệu báo cáo." onRetry={() => report.refetch()} />
    );
  }

  const coreReadAt = coreReadTime.safeParse(data.metadata?.coreReadAt);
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
      <Results report={data} />
    </>
  );
}

// TV1 supplies a non-secret session/scope identifier and the approved Core client.
export function ReportsDashboard({ scopeKey, loadReport, cinemas, movies }) {
  const [params, setParams] = useSearchParams();
  const date = today();
  const values = {
    from: params.get('from') ?? date,
    to: params.get('to') ?? date,
    cinemaId: params.get('cinemaId') ?? '',
    movieId: params.get('movieId') ?? '',
  };
  const dateRangeValid = isValidDateRange({ from: values.from, to: values.to });
  const available = Boolean(scopeKey && loadReport);
  const optionFilters = { from: values.from, to: values.to };
  const scopedOptions = useQuery({
    queryKey: ['reports', scopeKey, 'scoped-cinema-options', optionFilters],
    enabled: available && !cinemas && dateRangeValid,
    retry: false,
    gcTime: 0,
    placeholderData: undefined,
    queryFn: ({ signal }) => loadReport(optionFilters, signal),
  });
  const scopedCinemas =
    cinemas ?? (scopedOptions.data?.byCinema ?? []).map(({ id, label }) => ({ id, name: label }));
  const options = { cinemaId: scopedCinemas, movieId: movies ?? [] };
  // Overview breakdown is a scoped suggestion list, not an assignment/authorization inventory.
  // Preserve valid URL cinema filters when a date range has no rows; Core validates scope.
  const schema = createFilterSchema({ ...options, cinemaId: cinemas });
  const parsed = schema.safeParse(values);
  const appliedErrors = parsed.success ? {} : z.flattenError(parsed.error).fieldErrors;

  return (
    <section className="space-y-5">
      <header>
        <h1 className="text-2xl font-bold">Báo cáo kinh doanh</h1>
        <p className="mt-2 text-muted-foreground">
          Doanh thu tính theo ngày thu và hoàn tiền. Vé bán và tỷ lệ lấp đầy tính theo ngày chiếu,
          giờ Việt Nam.
        </p>
        <p className="mt-2 text-sm text-muted-foreground">
          Báo cáo phục vụ vận hành. Core và Payment có thể cập nhật ở các thời điểm khác nhau. Dùng
          sổ tài chính đã chốt để đối soát cuối kỳ.
        </p>
      </header>
      <ReportFilters
        key={scopeKey ?? 'unavailable'}
        schema={schema}
        options={options}
        values={values}
        appliedErrors={appliedErrors}
        cinemaSuggestionsOnly={!cinemas}
        apply={(filters) => setParams(new URLSearchParams(filters))}
      />
      {available && dateRangeValid && scopedOptions.isPending && (
        <p role="status" className="text-sm text-muted-foreground">
          Đang tải danh sách rạp trong phạm vi được cấp.
        </p>
      )}
      {available && !cinemas && dateRangeValid && scopedOptions.isError && (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-destructive">
          <p>Không tải được danh sách rạp trong phạm vi được cấp.</p>
          <Button type="button" variant="outline" onClick={() => scopedOptions.refetch()}>
            Thử lại
          </Button>
        </div>
      )}
      {!available ? (
        <ErrorState message="Báo cáo chưa khả dụng trong phiên làm việc này." />
      ) : !parsed.success ? (
        <p className="text-sm text-muted-foreground">
          Điều chỉnh bộ lọc rồi bấm Xem báo cáo để tải dữ liệu.
        </p>
      ) : !cinemas && scopedOptions.isPending ? null : !cinemas && scopedOptions.isError ? null : (
        <ScopedReport
          scopeKey={scopeKey}
          loadReport={loadReport}
          filters={Object.fromEntries(
            Object.entries(parsed.data).filter(([, value]) => value !== ''),
          )}
          initialReport={
            !parsed.data.cinemaId && !parsed.data.movieId ? scopedOptions.data : undefined
          }
        />
      )}
    </section>
  );
}
