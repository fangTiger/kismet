'use client';

import { useQuery } from '@tanstack/react-query';
import type { IChartApi, Time, UTCTimestamp } from 'lightweight-charts';
import { LineChart } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { priceGranularitySchema, type ReadResponse } from 'kismet-api';
import { formatUnits } from 'viem';
import { formatOt, formatPrice, formatPriceNumber } from '../../lib/format';
import {
  outcomeName,
  priceRange,
  type Granularity,
  type HistoryRange,
  type MarketDetails,
} from '../../lib/market-data';
import { readApi } from '../../lib/read-api';
import { Button } from '../ui/button';
import { Select } from '../ui/select';

const ranges = [
  'hour',
  'day',
  'week',
  'month',
] as const satisfies HistoryRange[];
const minGranularity = {
  hour: '1m',
  day: '5m',
  week: '1h',
  month: '1d',
} as const;
const granularities = priceGranularitySchema.options;
type Points = ReadResponse<'priceHistory'>['points'];

function intervalFits(granularity: Granularity, range: HistoryRange) {
  return (
    granularities.indexOf(granularity) >=
    granularities.indexOf(minGranularity[range])
  );
}

function BrowserChart({
  points,
  label,
  granularity,
}: {
  points: Points;
  label: string;
  granularity: Granularity;
}) {
  const host = useRef<HTMLDivElement>(null);
  const tooltip = useRef<HTMLSpanElement>(null);
  const locale = useLocale();
  const t = useTranslations('Chart');

  useEffect(() => {
    const container = host.current;
    if (!container) return;
    delete container.dataset.chartUnavailable;
    let cancelled = false;
    let chart: IChartApi | undefined;
    let updateTheme: (() => void) | undefined;
    let themeObserver: MutationObserver | undefined;
    const systemTheme = window.matchMedia('(prefers-color-scheme: dark)');
    const date = new Intl.DateTimeFormat(locale, {
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
      ...(granularity !== '1d' && { hour: '2-digit', minute: '2-digit' }),
    });
    const price = (value: number) => formatPriceNumber(value, locale);
    const fullPrices = new Map(points.map(({ bucketStart, price }) => [
      Number(bucketStart), `${formatOt(price, locale)} USDC`,
    ]));
    const formatTime = (time: Time) =>
      typeof time === 'number' ? date.format(time * 1000) : '';

    void import('lightweight-charts')
      .then(({ AreaSeries, ColorType, createChart }) => {
        if (cancelled) return;
        chart = createChart(container, {
          autoSize: true,
          localization: {
            locale,
            timeFormatter: formatTime,
            priceFormatter: price,
          },
          layout: {
            background: { type: ColorType.Solid, color: 'transparent' },
            attributionLogo: false,
          },
          rightPriceScale: { borderVisible: false },
          timeScale: {
            borderVisible: false,
            timeVisible: granularity !== '1d',
            secondsVisible: false,
            tickMarkFormatter: formatTime,
          },
          handleScroll: { mouseWheel: false, vertTouchDrag: false },
          handleScale: { mouseWheel: false },
        });
        const series = chart.addSeries(AreaSeries, {
          lineWidth: 2,
          priceFormat: {
            type: 'custom',
            formatter: price,
            minMove: 1e-18,
            // 显式提供十进制基数，避免浮点倒数让刻度计算偏离十进制。
            base: 1e18,
          },
        });
        series.setData(
          points.map(({ bucketStart, price }) => ({
            time: Number(bucketStart) as UTCTimestamp,
            value: Number(formatUnits(BigInt(price), 18)),
          })),
        );
        chart.subscribeCrosshairMove(({ time }) => {
          container.title = (typeof time === 'number' ? fullPrices.get(time) : undefined) ?? fullPrices.get(Number(points.at(-1)?.bucketStart)) ?? '';
          if (tooltip.current) {
            tooltip.current.textContent = typeof time === 'number' ? fullPrices.get(time) ?? '' : '';
            tooltip.current.hidden = !tooltip.current.textContent;
          }
        });
        chart.timeScale().fitContent();
        updateTheme = () => {
          const probe = document.createElement('span');
          probe.hidden = true;
          container.append(probe);
          const color = (token: string) => {
            probe.style.color = `var(${token})`;
            return getComputedStyle(probe).color;
          };
          chart?.applyOptions({
            layout: { textColor: color('--muted') },
            grid: {
              vertLines: { color: color('--line') },
              horzLines: { color: color('--line') },
            },
          });
          series.applyOptions({
            lineColor: color('--quote'),
            topColor: color('--chart-fill'),
            bottomColor: 'transparent',
          });
          probe.remove();
        };
        updateTheme();
        themeObserver = new MutationObserver(updateTheme);
        themeObserver.observe(document.documentElement, {
          attributeFilter: ['data-theme'],
        });
        systemTheme.addEventListener('change', updateTheme);
      })
      .catch(() => {
        if (cancelled) return;
        chart?.remove();
        chart = undefined;
        container.dataset.chartUnavailable = 'true';
      });

    return () => {
      cancelled = true;
      chart?.remove();
      themeObserver?.disconnect();
      if (updateTheme) systemTheme.removeEventListener('change', updateTheme);
    };
  }, [granularity, locale, points]);

  return (
    <figure className="history-figure">
      <div className="chart-frame">
        <div className="chart-canvas" ref={host} role="img" aria-label={label}
          title={`${formatOt(points.at(-1)!.price, locale)} USDC`} />
        <span className="chart-price-tooltip" ref={tooltip} hidden />
      </div>
      <p className="chart-fallback small-copy" aria-live="polite">
        {t('error')}
      </p>
      <figcaption>
        <a
          href="https://www.tradingview.com/"
          target="_blank"
          rel="noopener noreferrer"
        >
          {t('attribution')}
        </a>
      </figcaption>
    </figure>
  );
}

export function PriceChart({ market }: { market: MarketDetails }) {
  const t = useTranslations('Chart');
  const markets = useTranslations('Markets');
  const locale = useLocale();
  const [tokenId, setTokenId] = useState(market.outcomes[0]?.tokenId ?? '');
  const [granularity, setGranularity] = useState<Granularity>('1h');
  const [range, setRange] = useState<HistoryRange>('week');
  const selected =
    market.outcomes.find((outcome) => outcome.tokenId === tokenId) ??
    market.outcomes[0];
  const selectedId = selected?.tokenId;

  const history = useQuery({
    queryKey: [
      'market-history',
      market.market,
      selectedId,
      granularity,
      range,
      market.timestampEnd,
    ],
    enabled: selectedId !== undefined,
    refetchInterval: 60_000,
    queryFn: ({ signal }) =>
      readApi('priceHistory', {
        params: { market: market.market },
        query: {
          tokenId: selectedId!,
          granularity,
          ...priceRange(
            granularity,
            range,
            Math.min(
              Math.floor(Date.now() / 1000),
              Number(market.timestampEnd),
            ),
          ),
        },
        signal,
      }),
  });

  function chooseRange(next: HistoryRange) {
    setRange(next);
    if (!intervalFits(granularity, next)) setGranularity(minGranularity[next]);
  }

  function chooseInterval(next: Granularity) {
    setGranularity(next);
    if (!intervalFits(next, range))
      setRange(
        ranges.filter((item) => intervalFits(next, item)).at(-1) ?? 'hour',
      );
  }

  const points = history.data?.points;
  const latest = points?.at(-1);

  return (
    <section
      className="surface detail-section chart-panel"
      aria-labelledby="history-title"
    >
      <div className="section-heading">
        <h2 id="history-title">
          <LineChart aria-hidden="true" className="size-5" />
          {t('title')}
        </h2>
        {selected ? (
          <Select
            aria-label={t('outcome')}
            value={selected.tokenId}
            onChange={(event) => setTokenId(event.target.value)}
          >
            {market.outcomes.map((outcome) => (
              <option key={outcome.tokenId} value={outcome.tokenId}>
                {outcomeName(outcome, locale)}
              </option>
            ))}
          </Select>
        ) : null}
      </div>
      {selected ? (
        <div className="chart-controls">
          <div className="chart-ranges" role="group" aria-label={t('range')}>
            {ranges.map((item) => (
              <button
                key={item}
                type="button"
                aria-pressed={range === item}
                onClick={() => chooseRange(item)}
              >
                {t(item)}
              </button>
            ))}
          </div>
          <Select
            aria-label={t('interval')}
            value={granularity}
            onChange={(event) =>
              chooseInterval(event.target.value as Granularity)
            }
          >
            {granularities.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </Select>
        </div>
      ) : null}
      {points && latest && selected ? (
        <BrowserChart
          points={points}
          granularity={granularity}
          label={t('summary', {
            outcome: outcomeName(selected, locale),
            price: formatPrice(latest.price, locale),
          })}
        />
      ) : (
        <div className="chart-empty" role="status">
          {history.isError ? (
            <>
              <p>{t('error')}</p>
              <Button variant="outline" onClick={() => void history.refetch()}>
                {markets('retry')}
              </Button>
            </>
          ) : selected && history.isPending ? (
            markets('loading')
          ) : (
            t('empty')
          )}
        </div>
      )}
    </section>
  );
}
