'use client';

import Image from 'next/image';
import {
  Bitcoin,
  ChartNoAxesCombined,
  Globe,
  Landmark,
  Palette,
  Trophy,
} from 'lucide-react';
import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import type { CSSProperties } from 'react';
import type { MarketStatus } from '../../lib/market-data';
import { Countdown, useMarketTime } from './clock';

const categoryIcons = {
  crypto: { icon: Bitcoin, hue: 34, end: '#743710' },
  sports: { icon: Trophy, hue: 151, end: '#164a46' },
  economy: { icon: Landmark, hue: 199, end: '#153667' },
  finance: { icon: ChartNoAxesCombined, hue: 197, end: '#134862' },
  culture: { icon: Palette, hue: 292, end: '#44215e' },
  politics: { icon: Globe, hue: 237, end: '#26356c' },
  tech: { icon: ChartNoAxesCombined, hue: 221, end: '#21366e' },
  technology: { icon: ChartNoAxesCombined, hue: 221, end: '#21366e' },
} as const;

export function MarketIcon({
  title,
  uri,
  category,
}: {
  title: string;
  uri: string;
  category?: string | null;
}) {
  const [failed, setFailed] = useState<string>();
  const key = category?.toLowerCase();
  const style =
    key && Object.hasOwn(categoryIcons, key)
      ? categoryIcons[key as keyof typeof categoryIcons]
      : undefined;
  const Icon = style?.icon;
  const hue =
    style?.hue ??
    Array.from(title).reduce<number>(
      (hash, letter) => (hash * 31 + letter.codePointAt(0)!) % 360,
      216,
    );
  return (
    <span
      className="market-icon"
      style={
        {
          '--market-hue': hue,
          '--market-icon-end': style?.end,
        } as CSSProperties
      }
      aria-hidden="true"
    >
      {Icon ? (
        <Icon size={19} />
      ) : (
        Array.from(title.trim())[0]?.toUpperCase() || 'K'
      )}
      {uri && failed !== uri && (
        <Image
          src={uri}
          alt=""
          fill
          sizes="64px"
          onError={() => setFailed(uri)}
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
