'use client';

import { useTranslations } from 'next-intl';
import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { countdownParts } from '../../lib/format';

const ClockContext = createContext(0);

export function MarketClock({
  now,
  children,
}: {
  now: number;
  children: ReactNode;
}) {
  const [current, setCurrent] = useState(now);
  useEffect(() => {
    const tick = () => setCurrent(Math.floor(Date.now() / 1000));
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <ClockContext.Provider value={current}>{children}</ClockContext.Provider>
  );
}

export function useMarketTime() {
  return useContext(ClockContext);
}

export function Countdown({ target }: { target: string }) {
  const t = useTranslations('Time');
  const parts = countdownParts(target, useMarketTime());
  if (parts.days) return t('days', parts);
  if (parts.hours) return t('hours', parts);
  if (parts.minutes) return t('minutes', parts);
  return t('seconds', parts);
}
