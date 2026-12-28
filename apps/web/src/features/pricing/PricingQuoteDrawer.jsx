import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ErrorState, LoadingState } from '../../components/async-state.jsx';
import { Button } from '../../components/ui/button.jsx';
import { Card } from '../../components/ui/feedback.jsx';
import { Select } from '../../components/ui/fields.jsx';
import { Drawer } from '../../components/ui/overlay.jsx';
import { formatVietnamTime } from '../../lib/format.js';
import { listPricingRules, pricingQueryKeys, quoteSeatPrices } from './pricing.api.js';
import { formatOptions, formatRulePrice, scopeName, SEAT_LABELS } from './pricing-presentation.js';

async function findQuoteRules(cinema, ids, accessToken) {
  const scopes = [{ scopeType: 'GLOBAL' }, { scopeType: 'CINEMA', scopeId: cinema.id }];
  if (cinema.clusterId) scopes.push({ scopeType: 'CLUSTER', scopeId: cinema.clusterId });
  const matching = new Map();
  await Promise.all(
    scopes.map(async (scope) => {
      for (let page = 1; ; page += 1) {
        const response = await listPricingRules({ ...scope, page, pageSize: 100 }, accessToken);
        for (const rule of response.data) {
          if (ids.includes(rule.id)) matching.set(rule.id, rule);
        }
        if (page >= (response.meta?.totalPages ?? 1) || matching.size === ids.length) break;
      }
    }),
  );
  return Array.from(matching.values());
}

function QuoteResults({ quote, cinema, accessToken, catalog, rules }) {
  const known = new Map(rules.map((rule) => [rule.id, rule]));
  const missing = Object.values(quote.pricesBySeatType)
    .map(({ ruleId }) => ruleId)
    .filter((id) => !known.has(id))
    .sort();
  const identifiers = [...new Set(missing)];
  const sources = useQuery({
    queryKey: pricingQueryKeys.quoteRules(cinema.id, identifiers, accessToken),
    queryFn: () => findQuoteRules(cinema, identifiers, accessToken),
    enabled: identifiers.length > 0,
  });
  for (const rule of sources.data ?? []) known.set(rule.id, rule);

  return (
    <section aria-label="Kết quả tra giá" className="space-y-3">
      <div>
        <h3 className="font-bold">
          {cinema.name} · {quote.format}
        </h3>
        <p className="text-small text-muted-foreground">
          Giá lúc {formatVietnamTime(quote.atTime)}
        </p>
      </div>
      <ul className="space-y-2">
        {Object.entries(SEAT_LABELS).map(([type, label]) => {
          const entry = quote.pricesBySeatType[type];
          if (!entry) return null;
          const rule = known.get(entry.ruleId);
          return (
            <li key={type}>
              <Card className="space-y-2 bg-background">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                  <span className="font-semibold">{label}</span>
                  <strong className="tabular-nums text-primary">
                    {formatRulePrice(entry.groupPriceVnd ?? entry.priceVnd, type)}
                  </strong>
                </div>
                <p className="text-small text-muted-foreground">
                  {rule
                    ? rule.name + ' · ' + scopeName(rule, catalog.cinemas, catalog.clusters)
                    : sources.isFetching
                      ? 'Đang tải quy tắc giá…'
                      : 'Chưa tìm thấy thông tin quy tắc.'}
                </p>
              </Card>
            </li>
          );
        })}
      </ul>
      {sources.isError && (
        <Button type="button" variant="ghost" onClick={() => sources.refetch()}>
          Thử tải lại tên quy tắc
        </Button>
      )}
    </section>
  );
}

export function PricingQuoteDrawer({ catalog, rules, accessToken, onClose }) {
  const [cinemaId, setCinemaId] = useState('');
  const [format, setFormat] = useState('2D');
  const cinema = catalog.cinemas.find(
    ({ id }) => id === cinemaId && catalog.activeCinemaIds.has(id),
  );
  const quote = useMutation({
    mutationFn: (filters) => quoteSeatPrices(filters, accessToken),
  });

  function submit(event) {
    event.preventDefault();
    if (cinema && !quote.isPending) quote.mutate({ cinemaId, format });
  }

  return (
    <Drawer open onClose={onClose} title="Tra giá áp dụng">
      <div className="space-y-5">
        {catalog.pending && <LoadingState label="Đang tải danh sách rạp…" />}
        {catalog.failed && (
          <ErrorState message="Không thể tải danh sách rạp." onRetry={catalog.retry} />
        )}
        {!catalog.pending && !catalog.failed && catalog.activeCinemaIds.size === 0 && (
          <p className="text-muted-foreground">Chưa có rạp đang hoạt động để tra giá.</p>
        )}
        <form onSubmit={submit} className="grid gap-3">
          <Select
            label="Rạp chiếu"
            value={cinemaId}
            disabled={quote.isPending || catalog.activeCinemaIds.size === 0}
            onChange={(event) => {
              setCinemaId(event.target.value);
              quote.reset();
            }}
            options={[
              { value: '', label: 'Chọn rạp chiếu' },
              ...catalog.cinemas
                .filter(({ id }) => catalog.activeCinemaIds.has(id))
                .map(({ id, name }) => ({ value: id, label: name })),
            ]}
          />
          <Select
            label="Định dạng chiếu"
            value={format}
            options={formatOptions}
            disabled={quote.isPending}
            onChange={(event) => {
              setFormat(event.target.value);
              quote.reset();
            }}
          />
          <Button type="submit" loading={quote.isPending} disabled={!cinema}>
            {quote.isPending ? 'Đang tra giá…' : 'Xem giá'}
          </Button>
        </form>
        {quote.isError && (
          <ErrorState
            message={
              quote.error.code === 'PRICING_RULE_NOT_FOUND'
                ? 'Chưa có đủ quy tắc giá hiệu lực cho rạp và định dạng đã chọn.'
                : quote.error.message
            }
          />
        )}
        {quote.isSuccess && cinema && (
          <QuoteResults
            quote={quote.data.data}
            cinema={cinema}
            catalog={catalog}
            rules={rules}
            accessToken={accessToken}
          />
        )}
      </div>
    </Drawer>
  );
}
