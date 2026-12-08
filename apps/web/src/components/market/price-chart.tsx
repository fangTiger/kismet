'use client';

import { useQueries, useQueryClient } from '@tanstack/react-query';
import type {
  AutoscaleInfoProvider,
  IChartApi,
  TickMarkFormatter,
  TickmarksPriceFormatterFn,
  Time,
  UTCTimestamp,
} from 'lightweight-charts';
import { Activity, SlidersHorizontal } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReadResponse } from 'kismet-api';
import {
  chartPriceStep,
  formatChartMarketCap,
  minimumChartRange,
} from '../../lib/chart-scale';
import { formatProbability } from '../../lib/format';
import {
  chartGranularity,
  initialHistory,
  marketCap,
  marketHistoryQuery,
  marketShare,
  outcomeName,
  type HistoryRange,
  type MarketDetails,
} from '../../lib/market-data';
import { readApi } from '../../lib/read-api';
import { Button } from '../ui/button';

const ranges = {
  hour: '1H',
  sixHours: '6H',
  day: '1D',
  week: '1W',
  month: '1M',
  all: 'All',
} as const;
const colors = [
  '#5b92ff',
  '#27c7c1',
  '#f5ab52',
  '#4ad48a',
  '#df743d',
  '#7299b9',
  '#c5b45b',
  '#31a9ec',
];
export const outcomeColor = (index: number) => colors[index % colors.length]!;

type Series = {
  label: string;
  color: string;
  points: { time: UTCTimestamp; value: number }[];
};
type History = ReadResponse<'priceHistory'>;

function BrowserChart({
  series,
  log,
  showTime,
}: {
  series: Series[];
  log: boolean;
  showTime: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const tooltip = useRef<HTMLDivElement>(null);
  const locale = useLocale();
  const t = useTranslations('Chart');
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const host = ref.current;
    if (!host) return;
    let chart: IChartApi | undefined;
    let observer: MutationObserver | undefined;
    let active = true;
    let updateTheme: (() => void) | undefined;
    const system = window.matchMedia('(prefers-color-scheme: dark)');
    const price = (value: number) => formatChartMarketCap(value, locale);
    let minimum = Infinity;
    let maximum = 0;
    for (const item of series) {
      for (const { value } of item.points) {
        minimum = Math.min(minimum, value);
        maximum = Math.max(maximum, value);
      }
    }
    const minMove = chartPriceStep(maximum);
    const tickmarksPriceFormatter: TickmarksPriceFormatterFn = (values) =>
      values.map((value) => formatChartMarketCap(value, locale, minMove));
    const scaleRange = minimumChartRange(minimum, maximum);
    const autoscaleInfoProvider: AutoscaleInfoProvider | undefined = scaleRange
      ? (original) => {
          const visible = original();
          return visible && { ...visible, priceRange: scaleRange };
        }
      : undefined;
    const dates = new Intl.DateTimeFormat(locale, {
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
      ...(showTime && { hour: '2-digit', minute: '2-digit' }),
    });
    const timeLabel = (time: Time) =>
      typeof time === 'number' ? dates.format(time * 1000) : '';

    const day = new Intl.DateTimeFormat(locale, {
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    });
    const clock = new Intl.DateTimeFormat(locale, {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone: 'UTC',
    });

    void import('lightweight-charts')
      .then((charts) => {
        if (!active) return;
        const { ColorType, LineSeries, PriceScaleMode, TickMarkType, createChart } =
          charts;
        const tickMarkFormatter: TickMarkFormatter = (time, type) => {
          if (typeof time !== 'number') return null;
          const formatter = type === TickMarkType.Time ? clock : day;
          return formatter.format(time * 1000);
        };
        chart = createChart(host, {
          autoSize: true,
          layout: {
            background: { type: ColorType.Solid, color: 'transparent' },
            attributionLogo: false,
            fontSize: 11,
            fontFamily: getComputedStyle(host).fontFamily,
          },
          localization: {
            locale,
            priceFormatter: price,
            tickmarksPriceFormatter,
            timeFormatter: timeLabel,
          },
          rightPriceScale: {
            borderVisible: false,
            mode: log ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal,
          },
          timeScale: {
            borderVisible: false,
            timeVisible: showTime,
            secondsVisible: false,
            fixLeftEdge: true,
            fixRightEdge: true,
            tickMarkMaxCharacterLength: 10,
            tickMarkFormatter,
          },
          handleScroll: { mouseWheel: false, vertTouchDrag: false },
          handleScale: { mouseWheel: false },
        });
        const lines = series.map((item) => {
          const line = chart!.addSeries(LineSeries, {
            color: item.color,
            lineWidth: 2,
            priceLineVisible: false,
            lastValueVisible: false,
            pointMarkersVisible: item.points.length === 1,
            autoscaleInfoProvider,
            priceFormat: {
              type: 'custom',
              formatter: price,
              minMove,
            },
          });
          line.setData(item.points);
          return line;
        });
        chart.subscribeCrosshairMove(({ time, seriesData }) => {
          const element = tooltip.current;
          if (!element) return;
          element.replaceChildren();
          if (time === undefined) return;
          const title = document.createElement('strong');
          title.textContent = timeLabel(time);
          element.append(title);
          lines.forEach((line, index) => {
            const value = seriesData.get(line);
            if (value && 'value' in value) {
              const row = document.createElement('span');
              row.textContent = `${series[index]!.label} · ${price(value.value)}`;
              element.append(row);
            }
          });
        });
        updateTheme = () => {
          const probe = document.createElement('span');
          probe.hidden = true;
          host.append(probe);
          const color = (token: string) => {
            probe.style.color = `var(${token})`;
            return getComputedStyle(probe).color;
          };
          chart?.applyOptions({
            layout: { textColor: color('--muted') },
            grid: {
              vertLines: { color: 'transparent' },
              horzLines: { color: color('--chart-grid') },
            },
          });
          probe.remove();
        };
        observer = new MutationObserver(updateTheme);
        observer.observe(document.documentElement, {
          attributeFilter: ['data-theme'],
        });
        system.addEventListener('change', updateTheme);
        updateTheme();
        chart.timeScale().fitContent();
      })
      .catch(() => {
        if (active) setFailed(true);
      });

    return () => {
      active = false;
      observer?.disconnect();
      if (updateTheme) system.removeEventListener('change', updateTheme);
      tooltip.current?.replaceChildren();
      chart?.remove();
    };
  }, [locale, log, series, showTime]);

  return (
    <div className="chart-frame">
      <div
        className="chart-canvas"
        ref={ref}
        role="img"
        aria-label={t('marketCapTitle')}
      />
      <div
        ref={tooltip}
        className="terminal-chart-tooltip"
        aria-hidden="true"
      />
      {failed && (
        <div className="chart-empty chart-fallback" role="status">
          {t('error')}
        </div>
      )}
    </div>
  );
}

export function PriceChart({
  market,
  initial,
  now,
}: {
  market: MarketDetails;
  initial?: History[];
  now: number;
}) {
  const t = useTranslations('Chart');
  const labels = useTranslations('Markets');
  const locale = useLocale();
  const client = useQueryClient();
  const [range, setRange] = useState<HistoryRange>(initialHistory.range);
  const [log, setLog] = useState(false);
  const querySet = useQueries({
    queries: market.outcomes.map(({ tokenId }) => ({
      queryKey: [
        'market-history',
        market.market,
        tokenId,
        range,
        market.timestampEnd,
      ],
      initialData:
        range === initialHistory.range
          ? initial?.find((item) => item.tokenId === tokenId)
          : undefined,
      initialDataUpdatedAt: now * 1000,
      refetchInterval: 60_000,
      retry: false,
      queryFn: ({ signal }: { signal: AbortSignal }) => {
        const query = marketHistoryQuery(
          market,
          tokenId,
          chartGranularity[range],
          range,
          Math.floor(Date.now() / 1000),
        );
        return readApi('priceHistory', {
          params: { market: market.market },
          query: { ...query, carry: 'true' },
          signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
        });
      },
    })),
    combine: (result) => ({
      data: result.map(({ data }) => data),
      pending: result.some((item) => item.isPending),
      failed: result.some((item) => item.isError),
    }),
  });
  const series = useMemo(
    () =>
      market.outcomes.map((outcome, index) => {
        const history = querySet.data[index];
        const points =
          history?.points.map(({ bucketStart, supply, price }) => ({
            time: Number(bucketStart) as UTCTimestamp,
            value: Number(marketCap(BigInt(supply), BigInt(price))) / 1e6,
          })) ?? [];
        const previous = points.at(-1);
        const end = Number(history?.to) - 1;
        if (previous && end > previous.time)
          points.push({ ...previous, time: end as UTCTimestamp });
        return {
          label: outcomeName(outcome, locale),
          color: outcomeColor(index),
          points,
        };
      }),
    [locale, market.outcomes, querySet.data],
  );
  const available = series.some(({ points }) => points.length > 0);
  const total = BigInt(market.totalMarketCap);
  const shares = market.outcomes.map((outcome, index) => ({
    tokenId: outcome.tokenId,
    name: outcomeName(outcome, locale),
    color: outcomeColor(index),
    share: marketShare(BigInt(outcome.marketCap), total),
  }));

  return (
    <section
      className="surface detail-section chart-panel terminal-chart"
      aria-labelledby="history-title"
    >
      <div className="chart-top">
        <h2 id="history-title">
          <Activity size={17} aria-hidden="true" /> {t('marketCapTitle')}
        </h2>
        <button
          type="button"
          className="icon-link chart-scale"
          aria-pressed={log}
          title={t('logScale')}
          aria-label={t('logScale')}
          onClick={() => setLog(!log)}
        >
          <SlidersHorizontal size={15} />
        </button>
      </div>
      <div className="chart-ranges" role="group" aria-label={t('range')}>
        {(Object.entries(ranges) as [HistoryRange, string][]).map(
          ([item, label]) => (
            <button
              type="button"
              aria-pressed={range === item}
              key={item}
              onClick={() => setRange(item)}
            >
              {item === 'all' ? t('all') : label}
            </button>
          ),
        )}
      </div>
      <figure className="history-figure">
        {available ? (
          <BrowserChart
            series={series}
            log={log}
            showTime={querySet.data.some(
              (item) =>
                item?.granularity.endsWith('m') || item?.granularity.endsWith('h'),
            )}
          />
        ) : (
          !querySet.failed && (
            <div className="chart-empty" role="status">
              {querySet.pending ? labels('loading') : t('capEmpty')}
            </div>
          )
        )}
        {querySet.failed && (
          <div className="chart-empty" role="status">
            <p>{t('error')}</p>
            <Button
              variant="outline"
              onClick={() =>
                void client.refetchQueries({
                  queryKey: ['market-history', market.market],
                  type: 'active',
                })
              }
              className="chart-retry"
            >
              {labels('retry')}
            </Button>
          </div>
        )}
        <figcaption>
          <ul className="chart-legend" aria-label={t('capShare')}>
            {shares.map(({ tokenId, name, color, share }) => (
              <li key={tokenId}>
                <i style={{ backgroundColor: color }} /> {name}{' '}
                <strong>{formatProbability(share.toString(), locale)}</strong>
              </li>
            ))}
          </ul>
          <div className="chart-share-track" aria-hidden="true">
            {shares.map(({ tokenId, color, share }) => (
              <span
                key={tokenId}
                style={{
                  backgroundColor: color,
                  flexGrow: Number(share) / 1e18,
                }}
              />
            ))}
          </div>
          <a
            className="chart-attribution"
            href="https://www.tradingview.com/"
            target="_blank"
            rel="noopener noreferrer"
          >
            {t('attribution')}
          </a>
        </figcaption>
      </figure>
    </section>
  );
}
