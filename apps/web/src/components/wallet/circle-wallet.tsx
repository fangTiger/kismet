'use client';

import { useConnectModal } from '@rainbow-me/rainbowkit';
import { useQuery } from '@tanstack/react-query';
import { formatUsdc } from '../../lib/format';
import { arcRpc } from '../../lib/market-rpc';
import { useLocale, useTranslations } from 'next-intl';
import { Dialog } from 'radix-ui';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { erc20Abi, isAddressEqual, type Address, type Hex } from 'viem';
import { z } from 'zod';
import {
  circleRequest,
  circleTradeFailure,
  CircleRequestError,
} from '../../lib/circle/client';
import {
  circleChallenge,
  circleEndpoints,
  circleInitialization,
  circleSession,
  circleTransaction,
  circleTransactionLookup,
} from 'kismet-api';
import { createCircleExecutor } from '../../lib/circle/executor';
import { TradeFailure, tradeError } from '../../lib/trade/errors';
import { confirmTradeReceipt } from '../../lib/trade/external';
import type { ResumableTradeExecutor } from '../../lib/trade/executor';
import type { EnsureTermsConsent } from '../../lib/trade/terms-consent';
import { Button } from '../ui/button';
import { useCircleSdk } from './use-circle-sdk';

type Session = z.output<typeof circleSession>;
type WalletIssue =
  | 'rateLimit'
  | 'sessionExpired'
  | 'setupExpired'
  | 'cancelled'
  | 'unavailable'
  | 'invalidCode';
type View = 'choose' | 'recover' | 'setup' | 'account';
type CircleWallet = {
  address?: Address;
  openLogin: () => void;
  sdkActive: boolean;
  loginOpen: boolean;
  signMessage: (
    address: Address,
    message: string,
    nonce: string,
  ) => Promise<Hex>;
  checkWallet: (address: Address) => void;
  tradeExecutor: (ensureTerms: EnsureTermsConsent) => ResumableTradeExecutor;
};
const CircleWalletContext = createContext<CircleWallet | undefined>(undefined);

export function useCircleWallet() {
  return useContext(CircleWalletContext);
}

function CircleBalance({
  address,
  collateral,
}: {
  address: Address;
  collateral?: Address;
}) {
  const t = useTranslations('CircleWallet');
  const locale = useLocale();
  const native = useQuery({
    queryKey: ['circle-native', address],
    queryFn: () => arcRpc.getBalance({ address }),
    refetchInterval: 5_000,
  });
  const balance = useQuery({
    queryKey: ['circle-usdc', address, collateral],
    enabled: Boolean(collateral),
    queryFn: () =>
      arcRpc.readContract({
        address: collateral!,
        abi: erc20Abi,
        functionName: 'balanceOf',
        args: [address],
      }),
    refetchInterval: 5_000,
  });
  const [copied, setCopied] = useState(false);
  return (
    <>
      <code className="break-all">{address}</code>
      <Button
        variant="outline"
        onClick={() =>
          void navigator.clipboard
            .writeText(address)
            .then(() => setCopied(true))
            .catch(() => undefined)
        }
      >
        {t(copied ? 'copied' : 'copy')}
      </Button>
      {balance.data !== undefined && (
        <p>{t('balance', { amount: formatUsdc(balance.data, locale) })}</p>
      )}
      {(balance.data === 0n || native.data === 0n) && (
        <p>
          <a
            className="text-link"
            target="_blank"
            rel="noreferrer"
            href="https://faucet.circle.com"
          >
            {t('faucet')}
          </a>
        </p>
      )}
    </>
  );
}

export function CircleWalletProvider({
  appId,
  collateral,
  restore,
  children,
}: {
  appId?: string;
  collateral?: Address;
  restore: boolean;
  children: ReactNode;
}) {
  const locale = useLocale();
  const t = useTranslations('CircleWallet');
  const errors = useTranslations('TradeErrors');
  const { openConnectModal } = useConnectModal();
  const [view, setView] = useState<View>();
  const [address, setAddress] = useState<Address>();
  const [code, setCode] = useState('');
  const [recoveryCode, setRecoveryCode] = useState<string>();
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState<WalletIssue>();
  const session = useRef<Session | undefined>(undefined);
  const loading = useRef<Promise<Session> | undefined>(undefined);
  const lock = useRef(false);
  const setup = useRef<{ expiredChallengeId?: string; complete?: boolean }>({});
  const sdk = useCircleSdk(
    Boolean(appId && (restore || view === 'setup' || address)),
    appId,
    locale,
  );

  const remember = useCallback(
    ({ recoveryCode: justCreated, ...current }: Session) => {
      session.current = current;
      setAddress(current.walletAddress ?? undefined);
      if (justCreated) {
        setRecoveryCode(justCreated);
        setConfirmed(false);
      }
      return current;
    },
    [],
  );

  const refresh = useCallback(
    (create = false) => {
      if (!loading.current) {
        loading.current = circleRequest('session', circleSession, { create })
          .then(remember)
          .finally(() => {
            loading.current = undefined;
          });
      }
      return loading.current;
    },
    [remember],
  );

  useEffect(() => {
    if (restore && appId) void refresh().catch(() => undefined);
  }, [appId, restore, refresh]);

  const clearSdk = sdk.clear;
  const expire = useCallback(() => {
    session.current = undefined;
    clearSdk();
    setAddress(undefined);
    setIssue('sessionExpired');
    setView('choose');
  }, [clearSdk]);

  const tradeRequest = useCallback(
    async <T,>(task: Promise<T>) => {
      try {
        return await task;
      } catch (error) {
        if (error instanceof CircleRequestError && error.status === 401)
          expire();
        if (
          error instanceof CircleRequestError &&
          error.status === 404 &&
          error.code === 'circle_transaction_missing'
        )
          throw error;
        throw circleTradeFailure(error);
      }
    },
    [expire],
  );

  const credentials = useCallback(
    (force = false, margin = 60_000) => {
      const current = session.current;
      return !force && current && current.expiresAt > Date.now() + margin
        ? Promise.resolve(current)
        : tradeRequest(refresh());
    },
    [refresh, tradeRequest],
  );

  const authenticated = useCallback(
    async <T extends z.ZodType>(path: string, schema: T, body?: object) => {
      const auth = await credentials();
      try {
        return await circleRequest(path, schema, body, auth);
      } catch (error) {
        if (!(
          error instanceof CircleRequestError &&
          error.code === 'circle_token_expired'
        ))
          return tradeRequest(Promise.reject(error));
        return tradeRequest(
          circleRequest(path, schema, body, await credentials(true)),
        );
      }
    },
    [credentials, tradeRequest],
  );

  const sdkExecute = sdk.execute;
  const execute = useCallback(
    async (id: string) => {
      const sdkCredentials = async (force = false) => {
        const { userToken, encryptionKey } = await credentials(force, 5_000);
        return { userToken, encryptionKey };
      };
      try {
        return await sdkExecute(id, await sdkCredentials());
      } catch (error) {
        if (tradeError(error) !== 'circleSessionExpired') throw error;
        return sdkExecute(id, await sdkCredentials(true));
      }
    },
    [credentials, sdkExecute],
  );

  const checkWallet = useCallback((account: Address) => {
    if (
      !session.current?.walletAddress ||
      !isAddressEqual(session.current.walletAddress, account)
    )
      throw new TradeFailure('walletChanged');
  }, []);

  const signMessage = useCallback(
    async (account: Address, message: string, nonce: string) => {
      checkWallet(account);
      const { challengeId } = await authenticated(
        'challenges/sign-message',
        circleChallenge,
        { message, nonce },
      );
      const { signature } = await execute(challengeId);
      checkWallet(account);
      if (!signature || !/^0x[\da-f]{130}$/i.test(signature))
        throw new TradeFailure('failed');
      return signature as Hex;
    },
    [authenticated, checkWallet, execute],
  );

  const handlers = useRef({ execute, authenticated });
  handlers.current = { execute, authenticated };
  const [executor] = useState(() => {
    const terms = { current: undefined as EnsureTermsConsent | undefined };
    const implementation = createCircleExecutor({
      ensureTerms: (account) => terms.current!(account),
      challenge: (intent) =>
        handlers.current.authenticated(
          'challenges/contract',
          circleChallenge,
          intent,
        ),
      execute: async (id) => {
        const result = await handlers.current.execute(id);
        const parsed = z.uuid().safeParse(result.transactionId ?? result.txId);
        return parsed.success ? { transactionId: parsed.data } : {};
      },
      lookup: async (key) => {
        try {
          return await handlers.current.authenticated(
            `transactions/by-ref?${new URLSearchParams({ refId: key })}`,
            circleTransactionLookup,
          );
        } catch (error) {
          if (!(error instanceof CircleRequestError && error.status === 404))
            throw error;
        }
      },
      transaction: async (id) => {
        try {
          return await handlers.current.authenticated(
            `transactions/${id}`,
            circleTransaction,
          );
        } catch (error) {
          // SDK 可能早于 Circle 查询接口公开交易 ID。
          if (error instanceof CircleRequestError && error.status === 404)
            throw new TradeFailure('network');
          throw error;
        }
      },
      receipt: (...args) => confirmTradeReceipt(...args),
    });
    return (ensureTerms: EnsureTermsConsent) => {
      terms.current = ensureTerms;
      return implementation;
    };
  });

  const openLogin = useCallback(() => {
    setIssue(undefined);
    setView(recoveryCode ? 'setup' : address ? 'account' : 'choose');
  }, [address, recoveryCode]);

  async function run(task: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setIssue(undefined);
    try {
      await task();
    } catch (error) {
      if (error instanceof CircleRequestError && error.status === 429)
        setIssue('rateLimit');
      else if (tradeError(error) === 'circleSessionExpired') expire();
      else if (tradeError(error) === 'challengeExpired')
        setIssue('setupExpired');
      else if (tradeError(error) === 'rejected') setIssue('cancelled');
      else setIssue('unavailable');
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }

  async function start() {
    const current = await refresh(true);
    setView(current.walletAddress ? undefined : 'setup');
  }

  async function recover() {
    setup.current = {};
    const current = await circleRequest('recover', circleSession, {
      recoveryCode: code,
    });
    remember(current);
    setCode('');
    setView(current.walletAddress ? undefined : 'setup');
  }

  async function initialize() {
    setRecoveryCode(undefined);
    let result = await authenticated(
      'initialize',
      circleInitialization,
      setup.current,
    );
    if ('challengeId' in result) {
      const { challengeId } = result;
      try {
        await execute(challengeId);
      } catch (error) {
        if (tradeError(error) === 'challengeExpired')
          setup.current = { expiredChallengeId: challengeId };
        throw error;
      }
      setup.current = { complete: true };
      for (let retries = 0; ; retries++) {
        try {
          result = await authenticated('initialize', circleInitialization, {
            complete: true,
          });
          break;
        } catch (error) {
          if (retries === 4 || tradeError(error) === 'circleSessionExpired')
            throw error;
          await new Promise<void>((resolve) => setTimeout(resolve, 1_000));
        }
      }
    }
    if (!('walletAddress' in result) || !session.current)
      throw new TradeFailure('failed');
    setup.current = {};
    remember({ ...session.current, walletAddress: result.walletAddress });
    setView(undefined);
  }

  async function logout() {
    await circleRequest('logout', circleEndpoints.logout.response, {});
    session.current = undefined;
    sdk.clear();
    setAddress(undefined);
    setView(undefined);
  }

  return (
    <CircleWalletContext.Provider
      value={{
        address,
        openLogin,
        sdkActive: sdk.sdkActive,
        loginOpen: Boolean(view),
        signMessage,
        checkWallet,
        tradeExecutor: executor,
      }}
    >
      {children}
      <Dialog.Root
        open={Boolean(view) && !sdk.sdkActive}
        onOpenChange={(open) => {
          if (!open && !busy && !recoveryCode) {
            setView(undefined);
            setCode('');
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="trade-sheet-overlay consent-overlay" />
          <Dialog.Content className="consent-dialog surface">
            <Dialog.Title className="text-xl font-semibold">
              {t(view ?? 'choose')}
            </Dialog.Title>
            <Dialog.Description>
              {t(
                view === 'setup' && recoveryCode
                  ? 'saveHelp'
                  : `${view ?? 'choose'}Help`,
              )}
            </Dialog.Description>
            {view === 'choose' && (
              <div className="grid gap-2">
                <Button
                  disabled={busy || !appId}
                  onClick={() => void run(start)}
                >
                  {t('pinWallet')}
                </Button>
                <Button
                  variant="outline"
                  disabled={busy || !openConnectModal}
                  onClick={() => {
                    setView(undefined);
                    openConnectModal?.();
                  }}
                >
                  {t('external')}
                </Button>
                <Button
                  variant="ghost"
                  disabled={busy || !appId}
                  onClick={() => {
                    setIssue(undefined);
                    setView('recover');
                  }}
                >
                  {t('recover')}
                </Button>
              </div>
            )}
            {view === 'recover' && (
              <form
                className="grid gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  void run(async () => {
                    try {
                      await recover();
                    } catch (error) {
                      if (
                        error instanceof CircleRequestError &&
                        error.status === 401
                      )
                        setIssue('invalidCode');
                      else throw error;
                    }
                  });
                }}
              >
                <label className="grid gap-2">
                  {t('code')}
                  <input
                    value={code}
                    className="portfolio-link-input"
                    onChange={(event) => setCode(event.target.value)}
                    autoComplete="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                    maxLength={45}
                  />
                </label>
                <Button type="submit" disabled={busy || !code.trim()}>
                  {t('recover')}
                </Button>
              </form>
            )}
            {view === 'setup' && (
              <>
                {recoveryCode && (
                  <>
                    <code className="break-all text-base">{recoveryCode}</code>
                    <label className="flex gap-2">
                      <input
                        type="checkbox"
                        checked={confirmed}
                        onChange={(event) => setConfirmed(event.target.checked)}
                      />
                      {t('saved')}
                    </label>
                  </>
                )}
                <Button
                  disabled={busy || Boolean(recoveryCode && !confirmed)}
                  onClick={() => void run(initialize)}
                >
                  {t('setPin')}
                </Button>
              </>
            )}
            {view === 'account' && address && (
              <>
                <CircleBalance address={address} collateral={collateral} />
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => void run(logout)}
                >
                  {t('logout')}
                </Button>
              </>
            )}
            {busy && <p role="status">{t('working')}</p>}
            {issue && (
              <p role="alert">
                {issue === 'sessionExpired'
                  ? errors('circleSessionExpired')
                  : t(issue)}
              </p>
            )}
            {!recoveryCode && (
              <Dialog.Close asChild>
                <Button variant="ghost" disabled={busy}>
                  {t('close')}
                </Button>
              </Dialog.Close>
            )}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </CircleWalletContext.Provider>
  );
}
