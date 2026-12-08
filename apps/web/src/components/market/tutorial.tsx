'use client';

import { useQuery } from '@tanstack/react-query';
import { ArrowRight, CircleHelp, Pause, Play, X } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { usePathname } from 'next/navigation';
import { Dialog } from 'radix-ui';
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { formatMarketMoney } from '../../lib/format';
import { readApi } from '../../lib/read-api';

export const tutorialStorageKey = 'kismet-market-tutorial';
const version = '1';

/** 仅在首页与市场详情页首次访问时自动弹出教程，后台、条款等页面只允许手动打开。 */
export function shouldAutoOpenTutorial(pathname: string | null) {
  return /^\/(?:zh|en)(?:\/markets\/[^/]+)?\/?$/.test(pathname ?? '');
}
const TutorialContext = createContext<((trigger: HTMLElement) => void) | null>(
  null,
);
const titles = ['poolTitle', 'multipleTitle', 'resolutionTitle'] as const;
const descriptions = ['poolCopy', 'multipleCopy', 'resolutionCopy'] as const;

function PoolGraphic({ open }: { open: boolean }) {
  const locale = useLocale();
  const t = useTranslations('Tutorial');
  const host = useRef<HTMLCanvasElement>(null);
  const [paused, setPaused] = useState(false);
  const phase = useRef(0);
  const pool = useQuery({
    queryKey: ['market-pool-total'],
    queryFn: ({ signal }) =>
      readApi('marketList', { query: { limit: '1' }, signal }),
    enabled: open,
  }).data?.totalPool;

  useEffect(() => {
    const canvas = host.current;
    if (!canvas || !window.matchMedia) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const colors = ['#1b53c5', '#228cb9', '#70bcdb', '#30b494', '#5986e5'];
    let frame = 0;
    let previousTime: number | undefined;
    function draw(time: number) {
      if (!ctx) return;
      ctx.clearRect(0, 0, 400, 400);
      if (!paused && !media.matches && previousTime !== undefined)
        phase.current += (time - previousTime) / 12000;
      previousTime = time;
      const offset = phase.current;
      for (let index = 0; index < 380; index += 1) {
        const angle = index * 2.39996 + offset * (index % 2 ? -0.6 : 0.9);
        const radius =
          114 + 47 * (((index * 37) % 109) / 109) + Math.sin(angle * 3) * 8;
        ctx.beginPath();
        ctx.fillStyle = colors[index % colors.length]!;
        ctx.globalAlpha = 0.42 + (index % 7) / 13;
        ctx.arc(
          200 + Math.cos(angle) * radius,
          200 + Math.sin(angle) * radius,
          0.8 + (index % 4) * 0.28,
          0,
          Math.PI * 2,
        );
        ctx.fill();
      }
      if (!paused && !media.matches) frame = requestAnimationFrame(draw);
    }
    const refresh = () => {
      cancelAnimationFrame(frame);
      previousTime = undefined;
      draw(performance.now());
    };
    refresh();
    media.addEventListener('change', refresh);
    return () => {
      cancelAnimationFrame(frame);
      media.removeEventListener('change', refresh);
    };
  }, [paused]);

  return (
    <>
      <div className="tutorial-pool">
        <canvas ref={host} width={400} height={400} aria-hidden="true" />
        <div className="tutorial-pool-value">
          <small>{t('poolLabel')}</small>
          <strong>
            {pool === undefined ? '—' : formatMarketMoney(pool, locale, false)}
          </strong>
        </div>
      </div>
      <button
        className="tutorial-pause"
        type="button"
        onClick={() => setPaused(!paused)}
        aria-pressed={paused}
      >
        {paused ? <Play size={14} /> : <Pause size={14} />}{' '}
        {t(paused ? 'resume' : 'pause')}
      </button>
    </>
  );
}

function TutorialGraphic({ step }: { step: number }) {
  const t = useTranslations('Tutorial');
  if (step === 0) return <PoolGraphic open />;
  if (step === 1)
    return (
      <div className="tutorial-multiple">
        <div>
          {t('samplePool')} <strong>$50.00</strong>
          <i />
        </div>
        <div>
          {t('sampleCap')} <strong>$20.00</strong>
          <i />
        </div>
        <strong>2.5x</strong>
      </div>
    );
  return (
    <ol className="tutorial-timeline">
      {(['close', 'resolve', 'dispute', 'finalise', 'claim'] as const).map(
        (entry) => (
          <li key={entry}>{t(entry)}</li>
        ),
      )}
    </ol>
  );
}

export function TutorialProvider({ children }: { children: ReactNode }) {
  const t = useTranslations('Tutorial');
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(0);
  const returnFocus = useRef<HTMLElement | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  const pathname = usePathname();

  useEffect(() => {
    if (!shouldAutoOpenTutorial(pathname)) return;
    try {
      if (window.localStorage.getItem(tutorialStorageKey) !== version)
        setOpen(true);
    } catch {
      setOpen(true);
    }
  }, [pathname]);

  function openTutorial(trigger: HTMLElement) {
    returnFocus.current = trigger;
    setStep(0);
    setOpen(true);
  }

  function dismiss() {
    setOpen(false);
    try {
      window.localStorage.setItem(tutorialStorageKey, version);
    } catch {
      // 禁用存储时仍可阅读和关闭教程。
    }
  }

  return (
    <TutorialContext.Provider value={openTutorial}>
      {children}
      <Dialog.Root
        open={open}
        onOpenChange={(next) => {
          if (!next) dismiss();
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="tutorial-overlay" />
          <Dialog.Content
            className="tutorial-dialog"
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              heading.current?.focus();
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              const target =
                returnFocus.current ??
                document.querySelector<HTMLElement>('.tutorial-help');
              target?.focus();
            }}
          >
            <div className="tutorial-copy">
              <Dialog.Title ref={heading} tabIndex={-1}>
                {t(titles[step]!)}
              </Dialog.Title>
              <Dialog.Description>{t(descriptions[step]!)}</Dialog.Description>
            </div>
            <div className="tutorial-graphic">
              <TutorialGraphic step={step} />
            </div>
            <div className="tutorial-actions">
              <Dialog.Close className="tutorial-skip" type="button">
                {t('skip')}
              </Dialog.Close>
              <button
                type="button"
                className="tutorial-next"
                onClick={() => {
                  if (step === titles.length - 1) dismiss();
                  else {
                    setStep(step + 1);
                    heading.current?.focus();
                  }
                }}
              >
                <span>
                  {t(step === titles.length - 1 ? 'done' : 'next')}{' '}
                  <ArrowRight size={16} />
                </span>
                <span>
                  {step + 1}/{titles.length}
                </span>
              </button>
            </div>
            <Dialog.Close
              type="button"
              className="tutorial-close"
              aria-label={t('closeDialog')}
            >
              <X size={17} />
            </Dialog.Close>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </TutorialContext.Provider>
  );
}

export function TutorialButton({
  className,
  children,
}: { className?: string; children?: ReactNode } = {}) {
  const open = useContext(TutorialContext);
  const t = useTranslations('Tutorial');
  const launch = (event: MouseEvent<HTMLButtonElement>) =>
    open?.(event.currentTarget);
  return (
    <button
      type="button"
      className={className ?? 'icon-link tutorial-help'}
      title={t('open')}
      aria-label={t('open')}
      onClick={launch}
    >
      {children ?? <CircleHelp size={18} aria-hidden="true" />}
    </button>
  );
}
