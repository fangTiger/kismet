import { formatUnits } from 'viem';
import { OT_DECIMALS, USDC_DECIMALS } from 'kismet-sdk';
import type { Locale } from '../i18n/routing';

function localizedUnits(
  amount: string | bigint,
  decimals: number,
  locale: Locale,
) {
  const [whole, fraction] = formatUnits(BigInt(amount), decimals).split('.');
  const formatter = new Intl.NumberFormat(locale);
  const integer = formatter.format(BigInt(whole!));
  if (!fraction) return integer;
  const separator = formatter
    .formatToParts(1.1)
    .find(({ type }) => type === 'decimal')?.value;
  return `${whole === '-0' ? '-' : ''}${integer}${separator}${fraction}`;
}

export const formatUsdc = (amount: string | bigint, locale: Locale) =>
  localizedUnits(amount, USDC_DECIMALS, locale);
export const formatOt = (amount: string | bigint, locale: Locale) =>
  localizedUnits(amount, OT_DECIMALS, locale);
export function formatPriceNumber(price: number, locale: Locale) {
  return new Intl.NumberFormat(locale, { minimumSignificantDigits: 4, maximumSignificantDigits: 4 }).format(price);
}

export function formatPrice(amount: string | bigint, locale: Locale) {
  return formatPriceNumber(Number(formatUnits(BigInt(amount), OT_DECIMALS)), locale);
}

export function formatTickOt(amount: string | bigint, tick: bigint, locale: Locale) {
  const decimals = formatUnits(tick, OT_DECIMALS).split('.')[1]?.length ?? 0;
  const formatted = formatOt(amount, locale);
  const separator = new Intl.NumberFormat(locale).formatToParts(1.1)
    .find(({ type }) => type === 'decimal')?.value ?? '.';
  if (decimals === 0) return formatted;
  const [integer, fraction = ''] = formatted.split(separator);
  return `${integer}${separator}${fraction.padEnd(decimals, '0')}`;
}

export function formatProbability(amount: string, locale: Locale) {
  return new Intl.NumberFormat(locale, {
    style: 'percent',
    maximumFractionDigits: 2,
  }).format(Number(formatUnits(BigInt(amount), 18)));
}

export function countdownParts(target: string, now: number) {
  const seconds = Math.max(0, Number(target) - now);
  return {
    days: Math.floor(seconds / 86400),
    hours: Math.floor(seconds / 3600) % 24,
    minutes: Math.floor(seconds / 60) % 60,
    seconds: seconds % 60,
  };
}

export function formatRelativeTime(
  timestamp: string,
  now: number,
  locale: Locale,
) {
  const offset = Number(timestamp) - now;
  const formatter = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  if (Math.abs(offset) >= 86400)
    return formatter.format(Math.trunc(offset / 86400), 'day');
  if (Math.abs(offset) >= 3600)
    return formatter.format(Math.trunc(offset / 3600), 'hour');
  if (Math.abs(offset) >= 60)
    return formatter.format(Math.trunc(offset / 60), 'minute');
  return formatter.format(offset, 'second');
}

export function formatDate(timestamp: string, locale: Locale) {
  return new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'UTC',
  }).format(Number(timestamp) * 1000);
}
