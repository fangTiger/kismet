'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { isAddressEqual, type Address } from 'viem';
import { useConfig, useSignMessage } from 'wagmi';
import { getAccount } from 'wagmi/actions';
import { readApi } from '../../lib/read-api';
import { inviteAction, UserApiError } from '../../lib/portfolio/user-api';
import { TradeFailure, tradeError } from '../../lib/trade/errors';
import { walletChain } from '../../lib/wallet-config';
import { Button } from '../ui/button';
import { QueryState } from './query-state';
import { useCircleWallet } from '../wallet/circle-wallet';

const storageKey = 'kismet-invitation';
const errors = {
  invitee_has_traded: 'inviteTraded',
  self_invitation: 'inviteSelf',
  invite_already_bound: 'inviteBound',
  invite_code_not_found: 'inviteMissing',
  index_lag: 'inviteLagFailed',
  index_busy: 'inviteLagFailed',
  invalid_nonce: 'inviteExpired',
  invalid_signature: 'inviteSignatureInvalid',
  rate_limited: 'inviteRateLimited',
} as const;

function pendingInvite(code?: string) {
  try {
    if (code) window.localStorage.setItem(storageKey, code);
    return code ?? window.localStorage.getItem(storageKey) ?? undefined;
  } catch {
    return code;
  }
}

function clearInvite(code: string) {
  try {
    if (window.localStorage.getItem(storageKey) === code)
      window.localStorage.removeItem(storageKey);
  } catch {
    // 隐私模式下仍可绑定当前页面的邀请码。
  }
}

export function SaveInvitation({ code }: { code: string }) {
  useEffect(() => {
    pendingInvite(code);
  }, [code]);
  return null;
}

export function Invites({
  account,
  wrongChain,
  landingCode,
}: {
  account: Address;
  wrongChain: boolean;
  landingCode?: string;
}) {
  const t = useTranslations('Portfolio');
  const trade = useTranslations('TradeErrors');
  const locale = useLocale();
  const config = useConfig();
  const circle = useCircleWallet();
  const { signMessageAsync } = useSignMessage();
  const client = useQueryClient();
  const locked = useRef(false);
  const [pendingCode, setPendingCode] = useState(landingCode);
  const [progress, setProgress] = useState<'signing' | 'lag'>();
  const [message, setMessage] = useState<string>();
  const [copied, setCopied] = useState(false);
  const [generated, setGenerated] = useState<string>();
  const [boundNow, setBoundNow] = useState(false);
  const queryKey = ['portfolio-invites', account];
  const invites = useQuery({
    queryKey,
    refetchInterval: 30_000,
    queryFn: ({ signal }) =>
      readApi('userInvites', { params: { address: account }, signal }),
  });

  useEffect(() => {
    setPendingCode(pendingInvite(landingCode));
  }, [landingCode]);

  async function submit(code?: string) {
    if (locked.current || wrongChain) return;
    locked.current = true;
    setMessage(undefined);
    setProgress('signing');
    const circleSigner = circle?.address && isAddressEqual(circle.address, account) ? circle : undefined;
    const checkWallet = () => {
      if (circleSigner) {
        circleSigner.checkWallet(account);
        return;
      }
      const wallet = getAccount(config);
      if (
        !wallet.isConnected ||
        !wallet.address ||
        !isAddressEqual(wallet.address, account)
      )
        throw new TradeFailure('walletChanged');
      if (wallet.chainId !== walletChain.id)
        throw new TradeFailure('wrongChain');
      return wallet;
    };
    try {
      const result = await inviteAction(
        code
          ? { address: account, purpose: 'invite_bind', code }
          : { address: account, purpose: 'invite_code' },
        (message, chainId, nonce) => {
          const wallet = checkWallet();
          if (chainId !== walletChain.id) throw new TradeFailure('wrongChain');
          if (circleSigner) return circleSigner.signMessage(account, message, nonce);
          return signMessageAsync({ account, message, connector: wallet?.connector });
        },
        { checkWallet, waiting: () => setProgress('lag') },
      );
      if (code) {
        clearInvite(code);
        setPendingCode(undefined);
        setMessage(t('inviteSuccess'));
        setBoundNow(true);
        if (invites.data)
          client.setQueryData(queryKey, {
            ...invites.data,
            bound: true,
            bindingValid: true,
          });
      } else {
        setGenerated(result.code);
      }
      // 更新邀请统计并保留当前会话已确认的写入结果。
      await client.invalidateQueries({ queryKey });
    } catch (error) {
      const code = error instanceof UserApiError ? error.code : undefined;
      const key = code && errors[code as keyof typeof errors];
      const issue = tradeError(error);
      setMessage(
        key ? t(key) : issue === 'failed' ? t('inviteFailed') : trade(issue),
      );
    } finally {
      setProgress(undefined);
      locked.current = false;
    }
  }

  const code = generated ?? invites.data?.code;
  const link =
    code && typeof window !== 'undefined'
      ? new URL(`/${locale}/invite/${code}`, window.location.origin).href
      : '';
  async function copyLink() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setMessage(t('copyFailed'));
    }
  }

  return (
    <section
      className="surface detail-section portfolio-section"
      id="invites"
      aria-labelledby="invites-title"
    >
      <div className="section-heading">
        <h2 id="invites-title">{t('invites')}</h2>
      </div>
      {pendingCode && (
        <div className="portfolio-invite-prompt">
          <p>{t('invitePrompt', { code: pendingCode })}</p>
          <div className="portfolio-actions">
            <Button
              disabled={wrongChain || Boolean(progress)}
              onClick={() => void submit(pendingCode)}
            >
              {t('bindInvite')}
            </Button>
            <Button
              variant="outline"
              disabled={Boolean(progress)}
              onClick={() => {
                clearInvite(pendingCode);
                setPendingCode(undefined);
              }}
            >
              {t('dismissInvite')}
            </Button>
          </div>
        </div>
      )}
      {invites.isError || !invites.data ? (
        <QueryState
          error={invites.isError}
          loading={invites.isPending}
          empty=""
          retry={invites.refetch}
        />
      ) : (
        <>
          <dl className="portfolio-metrics">
            <div>
              <dt>{t('invited')}</dt>
              <dd>{invites.data.invited}</dd>
            </div>
            <div>
              <dt>{t('validInvites')}</dt>
              <dd>{invites.data.validInvitees}</dd>
            </div>
          </dl>
          {(invites.data.bound || boundNow) && !pendingCode && (
            <p className="small-copy">
              {t(
                invites.data.bindingValid || boundNow
                  ? 'inviteBound'
                  : 'inviteBindingInvalid',
              )}
            </p>
          )}
          {link ? (
            <div className="portfolio-actions">
              <input
                className="portfolio-link-input"
                readOnly
                aria-label={t('inviteLink')}
                value={link}
                onFocus={(event) => event.target.select()}
              />
              <Button variant="outline" onClick={() => void copyLink()}>
                {t(copied ? 'copied' : 'copyLink')}
              </Button>
            </div>
          ) : (
            <Button
              variant="outline"
              disabled={wrongChain || Boolean(progress)}
              onClick={() => void submit()}
            >
              {t('generateInvite')}
            </Button>
          )}
        </>
      )}
      {(message || progress) && (
        <p className="small-copy" role="status">
          {progress ? t(progress === 'lag' ? 'inviteLag' : 'signing') : message}
        </p>
      )}
    </section>
  );
}
