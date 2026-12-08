'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { isAddress, isAddressEqual } from 'viem';
import { useAccount, useConfig, useSignMessage } from 'wagmi';
import { getAccount } from 'wagmi/actions';
import { Link } from '../../i18n/navigation';
import { walletChain } from '../../lib/wallet-config';
import { Button } from '../ui/button';
import { SwitchNetworkButton, WalletButton } from '../wallet/wallet-button';
import { AlertsPanel } from './alerts-panel';
import { AdminApiError, adminApi } from './api';
import { FinalisationsPanel } from './finalisations-panel';
import { QuestionsPanel } from './questions-panel';
import { ResolutionsPanel } from './resolutions-panel';
import { AdminError, AdminLoading } from './shared';

const sections = {
  questions: '/admin',
  resolutions: '/admin/resolutions',
  finalisations: '/admin/finalisations',
  alerts: '/admin/alerts',
} as const;
type Section = keyof typeof sections;
const sectionKeys = Object.keys(sections) as Section[];
const panels = {
  questions: QuestionsPanel,
  resolutions: ResolutionsPanel,
  finalisations: FinalisationsPanel,
  alerts: AlertsPanel,
};

export function AdminConsole({ section }: { section: Section }) {
  const t = useTranslations('Admin');
  const wallet = useAccount();
  const config = useConfig();
  const { signMessageAsync } = useSignMessage();
  const client = useQueryClient();
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState<unknown>();
  const [deniedAddress, setDeniedAddress] = useState<string>();
  const session = useQuery({
    queryKey: ['admin-session'],
    queryFn: async () => {
      try {
        return await adminApi('session');
      } catch (error) {
        if (error instanceof AdminApiError && error.status === 401) return null;
        throw error;
      }
    },
    retry: false,
    refetchInterval: 30_000,
  });
  const address = session.data?.address;
  const active =
    !session.isError &&
    address &&
    isAddress(address) &&
    (!wallet.address || isAddressEqual(address, wallet.address));
  const denied =
    (session.error instanceof AdminApiError && session.error.status === 403) ||
    Boolean(wallet.address && deniedAddress === wallet.address.toLowerCase());
  const Panel = panels[section];

  function resetData() {
    client.removeQueries({ queryKey: ['admin-data'] });
  }

  async function login() {
    if (!wallet.address || lock.current) return;
    const signer = wallet.address;
    lock.current = true;
    setBusy(true);
    setIssue(undefined);
    try {
      const { message, chainId } = await adminApi('nonce', {
        body: { address: signer },
      });
      function verifyWallet() {
        const current = getAccount(config);
        if (
          !current.isConnected ||
          !current.address ||
          !isAddressEqual(current.address, signer) ||
          current.chainId !== chainId
        )
          throw new Error('签名钱包或网络已变更');
        return current.connector;
      }
      const signature = await signMessageAsync({
        message,
        account: signer,
        connector: verifyWallet(),
      });
      verifyWallet();
      const next = await adminApi('login', { body: { message, signature } });
      await client.cancelQueries({ queryKey: ['admin-session'] });
      resetData();
      setDeniedAddress(undefined);
      client.setQueryData(['admin-session'], { address: next.address });
    } catch (error) {
      if (error instanceof AdminApiError && error.status === 403)
        setDeniedAddress(signer.toLowerCase());
      else setIssue(error);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  async function logout() {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setIssue(undefined);
    try {
      await adminApi('logout');
      await client.cancelQueries({ queryKey: ['admin-session'] });
      client.setQueryData(['admin-session'], null);
      resetData();
    } catch (error) {
      setIssue(error);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="admin-console">
      <div className="admin-heading">
        <h1>{t('title')}</h1>
        {address && (
          <Button variant="outline" disabled={busy} onClick={logout}>
            {t('logout')}
          </Button>
        )}
      </div>
      <AdminError error={issue} />
      {session.isPending ? (
        <AdminLoading />
      ) : denied && !active ? (
        <section className="surface admin-section">
          <h2>{t('denied')}</h2>
          <p>{t('deniedDetail')}</p>
        </section>
      ) : active ? (
        <>
          <nav className="admin-nav" aria-label={t('title')}>
            {sectionKeys.map((key) => (
              <Link
                key={key}
                href={sections[key]}
                aria-current={key === section ? 'page' : undefined}
              >
                {t(key)}
              </Link>
            ))}
          </nav>
          <Panel actor={address} />
        </>
      ) : (
        <section className="surface admin-section">
          <h2>{t('loginTitle')}</h2>
          <p>{t('loginDetail')}</p>
          <AdminError error={session.error} />
          {session.isError ? (
            <Button variant="outline" onClick={() => void session.refetch()}>
              {t('refresh')}
            </Button>
          ) : !wallet.isConnected ? (
            <WalletButton externalOnly />
          ) : wallet.chainId !== walletChain.id ? (
            <SwitchNetworkButton />
          ) : (
            <Button disabled={busy} onClick={login}>
              {t(busy ? 'loading' : 'login')}
            </Button>
          )}
        </section>
      )}
    </div>
  );
}
