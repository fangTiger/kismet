'use client';

import { useConnectModal } from '@rainbow-me/rainbowkit';
import { ArrowLeftRight, ArrowUpRight, Info, X } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { Dialog } from 'radix-ui';
import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { Link } from '../../i18n/navigation';
import { roundDownToTick } from 'kismet-sdk';
import {
  formatOt,
  formatPrice,
  formatTickOt,
  formatUsdc,
} from '../../lib/format';
import {
  arcscan,
  outcomeName,
  type MarketDetails,
  type MarketStatus,
} from '../../lib/market-data';
import type { TradeDeployment } from '../../lib/trade/chain';
import {
  minimumBuyBudget,
  remainingBuyLimit,
  slippageMinimum,
} from '../../lib/trade/quote';
import { Button } from '../ui/button';
import { Select } from '../ui/select';
import { NonceRecoveryButton } from '../wallet/nonce-recovery-button';
import { SwitchNetworkButton } from '../wallet/wallet-button';
import { useCircleWallet } from '../wallet/circle-wallet';
import { useTrade } from './use-trade';

const desktopMedia = '(min-width: 800px)';
const mobileSnapshot = () =>
  window.matchMedia ? !window.matchMedia(desktopMedia).matches : false;
function subscribeMobile(callback: () => void) {
  const media = window.matchMedia?.(desktopMedia);
  media?.addEventListener('change', callback);
  return () => media?.removeEventListener('change', callback);
}

function Risk() {
  const t = useTranslations('Detail');
  const compliance = useTranslations('Compliance');
  return (
    <p className="risk-copy">
      <Info aria-hidden="true" className="size-4 shrink-0" />
      <span>{t('risk')} <Link href="/risk" className="underline">{compliance('risk')}</Link></span>
    </p>
  );
}

function TradeForm({
  market,
  form,
  connect,
}: {
  market: MarketDetails;
  form: ReturnType<typeof useTrade>;
  connect: () => void;
}) {
  const t = useTranslations('Trade');
  const errors = useTranslations('TradeErrors');
  const locale = useLocale();
  const label = useId();
  const {
    side,
    token,
    input,
    slippage,
    customSlippage,
    slippageBps,
    quote,
    quotedAt,
    funds,
    state,
    issue,
    busy,
    stage,
    indexing,
    isApproval,
    account,
    wrongChain,
    approval,
    quoting,
    pending,
  } = form;
  const recovery = stage?.phase === 'failure' ? stage.recovery : undefined;
  const submitDisabled =
    busy || Boolean(state?.status) || Boolean(account && (!funds || !quote || issue));
  const buy = side === 'buy';
  const paused = state?.status;
  const amountLabel = t(buy ? 'budget' : 'quantity');
  const minimum =
    quote && slippageBps !== undefined
      ? slippageMinimum(buy ? quote.ot : quote.collateral, slippageBps)
      : undefined;
  const tradeLabel = t(
    approval
      ? buy
        ? 'approveUsdc'
        : 'approveOt'
      : buy
        ? 'submitBuy'
        : 'submitSell',
  );
  const insufficient =
    issue === 'balance' ||
    issue === 'gas' ||
    funds?.gasBalance === 0n ||
    funds?.balance === 0n ||
    (stage?.phase === 'failure' && ['balance', 'gas'].includes(stage.issue));
  const minimumBudget = state
    ? formatUsdc(minimumBuyBudget(state.limits.minBuy, state.feeBps), locale)
    : '';
  const marketLimit = state
    ? formatUsdc(
        remainingBuyLimit(state.limits, funds?.cumulative ?? 0n),
        locale,
      )
    : '';
  const maxBuy = state ? formatUsdc(state.limits.maxBuy, locale) : '';

  function explain(key: NonNullable<typeof issue>) {
    if (key === 'belowMinimum' && state)
      return t('minimumBudget', { amount: minimumBudget });
    if (key === 'aboveMaximum' && state)
      return t('maximumBudget', { amount: maxBuy });
    if (key === 'marketLimit' && state)
      return t('marketLimit', { amount: marketLimit });
    return errors(key);
  }

  return (
    <>
      <div className="trade-form">
        <fieldset className="trade-fields" disabled={busy || Boolean(paused)}>
          <div className="trade-side" role="group" aria-label={t('direction')}>
            {(['buy', 'sell'] as const).map((choice) => (
              <button
                key={choice}
                type="button"
                aria-pressed={choice === side}
                onClick={() => {
                  if (choice === side) return;
                  form.setSide(choice);
                  form.setInput('');
                  form.resetFeedback();
                }}
              >
                {t(choice)}
              </button>
            ))}
          </div>
          <label className="trade-field">
            {t('outcome')}
            <Select
              value={token}
              onChange={(event) => {
                form.setToken(event.target.value);
                form.resetFeedback();
              }}
            >
              {market.outcomes.map((option) => (
                <option key={option.tokenId} value={option.tokenId}>
                  {outcomeName(option, locale)}
                </option>
              ))}
            </Select>
          </label>
          <div className="trade-field">
            <div className="trade-input-heading">
              <label htmlFor={label}>{amountLabel}</label>
              {!buy && (
                <button
                  type="button"
                  className="text-link"
                  disabled={!funds || !state || funds.otBalance < state.tick}
                  onClick={() => {
                    if (funds && state) {
                      form.setInput(
                        formatTickOt(
                          roundDownToTick(funds.otBalance, state.tick),
                          state.tick,
                          'en',
                        ).replaceAll(',', ''),
                      );
                      form.resetFeedback();
                    }
                  }}
                >
                  {t('sellAll')}
                </button>
              )}
            </div>
            <div className="trade-input">
              <input
                id={label}
                value={input}
                inputMode="decimal"
                placeholder="0.00"
                maxLength={80}
                onChange={(event) => {
                  form.setInput(event.target.value);
                  form.resetFeedback();
                }}
                autoComplete="off"
              />
              <span>{buy ? 'USDC' : 'OT'}</span>
            </div>
            {funds && (
              <div className="trade-balance small-copy">
                <span title={t('gasHint')}>
                  {t('balance', { amount: formatUsdc(funds.balance, locale) })}
                </span>
                {!buy && (
                  <span>
                    {t('otBalance', {
                      amount: formatOt(funds.otBalance, locale),
                    })}
                  </span>
                )}
                {buy && state && (
                  <span>{t('remaining', { amount: marketLimit })}</span>
                )}
              </div>
            )}
          </div>
          <div className="trade-field">
            <span id={`${label}-slippage`}>{t('slippage')}</span>
            <div
              className="trade-slippage"
              role="group"
              aria-labelledby={`${label}-slippage`}
            >
              {['0.5', '1', '3', 'custom'].map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={slippage === value}
                  onClick={() => form.setSlippage(value)}
                >
                  {value === 'custom' ? t('custom') : `${value}%`}
                </button>
              ))}
            </div>
            {slippage === 'custom' && (
              <div className="trade-input">
                <input
                  aria-label={t('customSlippage')}
                  inputMode="decimal"
                  placeholder="1"
                  value={customSlippage}
                  maxLength={6}
                  onChange={(event) =>
                    form.setCustomSlippage(event.target.value)
                  }
                />
                <span>%</span>
              </div>
            )}
          </div>
        </fieldset>
        {quote && state && (
          <div className="trade-quote">
            <div className="trade-quote-heading">
              <strong>{t('quote')}</strong>
              {quotedAt && (
                <time
                  className="small-copy"
                  dateTime={new Date(quotedAt).toISOString()}
                >
                  {new Intl.DateTimeFormat(locale, {
                    timeStyle: 'medium',
                  }).format(quotedAt)}
                </time>
              )}
            </div>
            <dl>
              <dt>{t(buy ? 'receiveOt' : 'sellQuantity')}</dt>
              <dd>{formatTickOt(quote.ot, state.tick, locale)} OT</dd>
              <dt>{t(buy ? 'estimatedPaid' : 'estimatedNet')}</dt>
              <dd>{formatUsdc(quote.collateral, locale)} USDC</dd>
              <dt>{t('averagePrice')}</dt>
              <dd title={`${formatOt(quote.averagePrice, locale)} USDC`}>
                {formatPrice(quote.averagePrice, locale)} USDC
              </dd>
              <dt title={t('impactHint')}>{t('impact')}</dt>
              <dd>
                {quote.priceImpactBps === null
                  ? '—'
                  : new Intl.NumberFormat(locale, {
                      style: 'percent',
                      maximumFractionDigits: 2,
                    }).format(Number(quote.priceImpactBps) / 10_000)}
              </dd>
              <dt>{t('protocolFee')}</dt>
              <dd>{formatUsdc(quote.protocolFee, locale)} USDC</dd>
              <dt>{t('integratorFee')}</dt>
              <dd>{formatUsdc(quote.integratorFee, locale)} USDC</dd>
              {minimum !== undefined && (
                <>
                  <dt>{t(buy ? 'minOt' : 'minUsdc')}</dt>
                  <dd>
                    {buy
                      ? `${formatOt(minimum, locale)} OT`
                      : `${formatUsdc(minimum, locale)} USDC`}
                  </dd>
                </>
              )}
            </dl>
          </div>
        )}
        {quoting && (
          <p className="small-copy" role="status">
            {t('quoting')}
          </p>
        )}
        {issue && (
          <p className="trade-warning" role="status">
            {explain(issue)}
          </p>
        )}
        {insufficient && account && (
          <p className="trade-faucet small-copy">
            <button
              type="button"
              className="text-link"
              onClick={() =>
                void navigator.clipboard
                  .writeText(account)
                  .catch(() => undefined)
              }
            >
              {t('copyAddress')} {account.slice(0, 6)}…{account.slice(-4)}
            </button>
            <a
              className="text-link"
              href="https://faucet.circle.com"
              target="_blank"
              rel="noopener noreferrer"
            >
              {t('faucet')} <ArrowUpRight aria-hidden="true" size={14} />
            </a>
          </p>
        )}
        {pending ? (
          <>
            {!stage && (
              <p className="trade-warning" role="status">
                {errors('receiptPending')}
              </p>
            )}
            <Button
              type="button"
              className="w-full"
              disabled={busy}
              onClick={() => void form.resume()}
            >
              {t('checkReceipt')}
            </Button>
          </>
        ) : wrongChain ? (
          <>
            <p className="trade-warning" role="status">
              {t('wrongChain')}
            </p>
            <SwitchNetworkButton className="w-full" />
          </>
        ) : (
          <Button
            className="w-full"
            onClick={() => {
              if (account) void form.submit();
              else connect();
            }}
            disabled={submitDisabled}
          >
            {busy && !stage
              ? t('checking')
              : account
                ? tradeLabel
                : t('connect')}
          </Button>
        )}
        {account && approval && !issue && (
          <p className="small-copy">{t('approvalHint')}</p>
        )}
        {stage && (
          <p
            className={
              stage.phase === 'failure' ? 'trade-warning' : 'small-copy'
            }
            role="status"
          >
            <span>
              {stage.phase === 'failure'
                ? explain(stage.issue)
                : t(
                    stage.phase === 'success' && isApproval
                      ? 'approvalSuccess'
                      : stage.phase,
                  )}
            </span>
            {'hash' in stage && stage.hash && (
              <>
                {' '}
                ·{' '}
                <a
                  className="text-link"
                  href={`${arcscan}/tx/${stage.hash}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {t('receipt')}
                </a>
              </>
            )}
          </p>
        )}
        {recovery && recovery.account === account && (
          <NonceRecoveryButton
            abandon={recovery.abandon}
            disabled={submitDisabled || wrongChain || Boolean(pending)}
            onAbandon={() => void form.submit()}
          />
        )}
        {indexing && (
          <p className="small-copy" role="status">
            {t(indexing === 'waiting' ? 'indexing' : 'indexUnavailable')}
          </p>
        )}
      </div>
      <Risk />
    </>
  );
}

function ActiveTradePanel({
  market,
  deployment,
}: {
  market: MarketDetails;
  deployment: TradeDeployment;
}) {
  const t = useTranslations('Trade');
  const form = useTrade(market, deployment);
  const mobile = useSyncExternalStore(
    subscribeMobile,
    mobileSnapshot,
    () => false,
  );
  const [open, setOpen] = useState(false);
  const { openConnectModal, connectModalOpen } = useConnectModal();
  const circle = useCircleWallet();
  const resumeDrawer = useRef(false);
  useEffect(() => {
    if (resumeDrawer.current && !connectModalOpen) {
      resumeDrawer.current = false;
      setOpen(true);
    }
  }, [connectModalOpen]);

  function connect() {
    if (circle) { circle.openLogin(); return; }
    if (!openConnectModal) return;
    if (mobile) {
      resumeDrawer.current = true;
      setOpen(false);
    }
    openConnectModal();
  }

  const content = <TradeForm market={market} form={form} connect={connect} />;
  if (mobile)
    return (
      <Dialog.Root open={open && !circle?.loginOpen && !circle?.sdkActive && !connectModalOpen} onOpenChange={setOpen}>
        <div className="mobile-trade-entry">
          <Dialog.Trigger asChild>
            <Button
              className="w-full"
              disabled={form.state?.status === 'paused'}
            >
              {t('title')}
            </Button>
          </Dialog.Trigger>
          {form.state?.status === 'paused' && (
            <p className="small-copy">{t('pausedMarket')}</p>
          )}
        </div>
        <Dialog.Portal>
          <Dialog.Overlay className="trade-sheet-overlay" />
          <Dialog.Content className="trade-sheet" aria-describedby={undefined}>
            <div className="trade-sheet-heading">
              <Dialog.Title>{t('title')}</Dialog.Title>
              <Dialog.Close asChild>
                <Button variant="ghost" aria-label={t('close')}>
                  <X size={20} />
                </Button>
              </Dialog.Close>
            </div>
            {content}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    );

  return (
    <aside
      className="surface trade-panel trade-desktop"
      aria-labelledby="trade-title"
    >
      <h2 id="trade-title">
        <ArrowLeftRight aria-hidden="true" className="size-5" />
        {t('title')}
      </h2>
      {content}
    </aside>
  );
}

export function TradePanel({
  status,
  market,
  deployment,
}: {
  status: MarketStatus;
  market?: MarketDetails;
  deployment?: TradeDeployment;
}) {
  const t = useTranslations('Trade');
  if (status === 'trading' && market?.outcomes.length && deployment) {
    return <ActiveTradePanel market={market} deployment={deployment} />;
  }
  return (
    <aside className="surface trade-panel" aria-labelledby="trade-title">
      <h2 id="trade-title">
        <ArrowLeftRight aria-hidden="true" className="size-5" />
        {t('title')}
      </h2>
      <Button disabled className="w-full" aria-describedby="trade-reason">
        {t('title')}
      </Button>
      <p id="trade-reason" className="small-copy">
        {t(
          status === 'upcoming'
            ? 'upcoming'
            : status === 'trading'
              ? 'unavailable'
              : 'closed',
        )}
      </p>
      <Risk />
    </aside>
  );
}
