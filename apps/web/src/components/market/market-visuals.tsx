'use client';

import { useLocale, useTranslations } from 'next-intl';
import type { CSSProperties } from 'react';
import { externalEvidence, type MarketStatus } from '../../lib/market-data';
import { Countdown, useMarketTime } from './clock';

export function MarketIcon({ title, uri }: { title: string; uri: string }) {
  const src = externalEvidence(uri);
  const hue = Array.from(title).reduce(
    (hash, letter) => (hash * 31 + letter.codePointAt(0)!) % 360,
    216,
  );
  return (
    <span
      className="market-icon"
      style={{ '--market-hue': hue } as CSSProperties}
      aria-hidden="true"
    >
      {Array.from(title.trim())[0]?.toUpperCase() || 'K'}
      {/* 使用校验过的市场图片地址，加载失败时保留首字母。 */}
      {src && (
        <img
          src={src}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={(event) => {
            event.currentTarget.hidden = true;
          }}
        />
      )}
    </span>
  );
}

export function Change24h({ value }: { value: number | null }) {
  const t = useTranslations('Markets');
  const locale = useLocale();
  const formatted =
    value === null
      ? '—'
      : new Intl.NumberFormat(locale, {
          maximumFractionDigits: 1,
          style: 'percent',
          signDisplay: 'exceptZero',
        }).format(value / 100);
  return (
    <small
      className="change-24h"
      data-direction={
        value && value > 0 ? 'up' : value && value < 0 ? 'down' : 'flat'
      }
      title={t('change')}
    >
      <span aria-hidden="true">
        {value && value > 0 ? '▴ ' : value && value < 0 ? '▾ ' : ''}
      </span>
      {formatted}
    </small>
  );
}

export function TimeRing({
  start,
  target,
  status,
}: {
  start: string;
  target: string;
  status: MarketStatus;
}) {
  const now = useMarketTime();
  const t = useTranslations('Markets');
  const end = Number(target);
  const left = Math.max(0, end - now);
  const portion = Math.min(1, left / Math.max(1, end - Number(start)));
  const live =
    (status === 'trading' || status === 'upcoming' || status === 'resolved') &&
    left > 0;
  return (
    <span
      className="time-ring"
      data-urgency={
        live
          ? left < 3600
            ? 'short'
            : left < 86400
              ? 'medium'
              : 'normal'
          : 'ended'
      }
      title={
        live ? t(status === 'upcoming' ? 'opensIn' : 'closesIn') : t('ended')
      }
    >
      <i
        style={{ '--remaining': `${portion * 100}%` } as CSSProperties}
        aria-hidden="true"
      />
      {live ? <Countdown target={target} /> : '—'}
    </span>
  );
}
