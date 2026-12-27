import { Card } from '../../components/ui/feedback.jsx';
import { Input, Select } from '../../components/ui/fields.jsx';
import { Table } from '../../components/ui/table.jsx';
import { Banknote, Ticket, Armchair } from 'lucide-react';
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
function Breakdown({ title, items }) {
  return (
    <Card className="min-w-0 md:p-6">
      <p className="mb-2 text-small text-muted-foreground md:hidden">
        Cuộn ngang để xem đủ các cột.
      </p>
      <Table label={title} className="min-w-[34rem] text-right">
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
      </Table>
    </Card>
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
          ['Doanh thu thuần', formatVnd(totals.revenueVnd), Banknote],
          ['Vé bán theo ngày chiếu', totals.sold, Ticket],
          ['Tỷ lệ lấp đầy theo ngày chiếu', percent(totals.occupancyPercent), Armchair],
        ].map(([label, value, Icon]) => (
          <Card key={label} className="min-w-0 p-5">
            <dt className="flex items-center justify-between gap-2 text-small text-muted-foreground md:min-h-10 lg:min-h-0">
              {label}
              <Icon size={20} className="shrink-0 text-primary" aria-hidden="true" />
            </dt>
            <dd className="mt-2 wrap-anywhere text-2xl font-bold tabular-nums">{value}</dd>
          </Card>
        ))}
      </dl>
      {!!daily.length && (
        <Card className="min-w-0 overflow-x-clip md:p-6">
          <h2 className="mb-4 text-lg font-semibold">Thu trừ hoàn theo ngày giao dịch</h2>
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
            <p className="mb-2 text-small text-muted-foreground md:hidden">
              Cuộn ngang để xem đủ các cột.
            </p>
            <Table label="Số liệu từng ngày" className="min-w-[34rem] text-right tabular-nums">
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
            </Table>
          </details>
        </Card>
      )}
      {byMovie.length > 0 && <Breakdown title="Theo phim" items={byMovie} />}
      {byCinema.length > 0 && <Breakdown title="Theo rạp" items={byCinema} />}
    </>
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

function ReportContent({ report }) {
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
      <Results report={report.data} />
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
        <ReportContent report={overview} />
      ) : !parsed.success ? (
        <p className="text-sm text-muted-foreground">
          Điều chỉnh bộ lọc rồi bấm Xem báo cáo để tải dữ liệu.
        </p>
      ) : (
        <ReportContent report={current} />
      )}
    </section>
  );
}
