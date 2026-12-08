'use client';

import { useTranslations } from 'next-intl';
import type { Address } from 'viem';
import { useEffect, useState } from 'react';
import { Link } from '../../i18n/navigation';
import { useCircleWallet } from '../wallet/circle-wallet';
import { useUserWallet } from '../wallet/use-user-wallet';
import { Button } from '../ui/button';
import { SwitchNetworkButton, WalletButton } from '../wallet/wallet-button';
import { Badge } from './badge';
import { Invites, SaveInvitation } from './invites';
import { Positions } from './positions';
import { TradeHistory } from './trade-history';
import {
  usePortfolioTransactions,
  type PortfolioDeployment,
} from './use-portfolio-transactions';
import { Experience } from './xp';

const sections = [
  'holdings',
  'claims',
  'history',
  'xp',
  'invites',
  'badge',
] as const;

function WalletNetworkNotice() {
  const trade = useTranslations('Trade');
  return (
    <div className="surface detail-section portfolio-row">
      <p>{trade('wrongChain')}</p>
      <SwitchNetworkButton />
    </div>
  );
}

function ConnectedPortfolio({
  account,
  wrongChain,
  deployment,
}: {
  account: Address;
  wrongChain: boolean;
  deployment: PortfolioDeployment;
}) {
  const t = useTranslations('Portfolio');
  const trade = useTranslations('Trade');
  const tx = usePortfolioTransactions(account, deployment);
  return (
    <>
      <nav className="portfolio-nav" aria-label={t('sections')}>
        {sections.map((section) => (
          <a key={section} href={`#${section}`}>
            {t(section)}
          </a>
        ))}
      </nav>
      {wrongChain && <WalletNetworkNotice />}
      {tx.pending && (
        <div className="surface detail-section portfolio-row">
          <p>{trade('confirmingTrade')}</p>
          <Button disabled={tx.busy} onClick={() => void tx.resume()}>
            {trade('checkReceipt')}
          </Button>
        </div>
      )}
      <Positions
        account={account}
        deployment={deployment}
        tx={tx}
        wrongChain={wrongChain}
      />
      <TradeHistory account={account} />
      <Experience account={account} />
      <Invites account={account} wrongChain={wrongChain} />
      <Badge account={account} tx={tx} wrongChain={wrongChain} />
    </>
  );
}

export function Portfolio({ deployment }: { deployment: PortfolioDeployment }) {
  const t = useTranslations('Portfolio');
  const wallet = useUserWallet();
  const circle = useCircleWallet();
  const [destination, setDestination] = useState<string>();

  useEffect(() => {
    if (!wallet.address || !destination) return;
    const target = document.getElementById(destination);
    if (target) {
      target.tabIndex = -1;
      target.focus();
    }
    setDestination(undefined);
  }, [wallet.address, destination]);

  return (
    <div className="portfolio-page">
      <header className="market-intro">
        <h1>{t('title')}</h1>
      </header>
      {wallet.address ? (
        <ConnectedPortfolio
          key={wallet.address}
          account={wallet.address}
          deployment={deployment}
          wrongChain={wallet.wrongChain}
        />
      ) : (
        <section className="surface empty-state page-state portfolio-connect">
          <p>{t('connectHelp')}</p>
          <WalletButton />
          {circle && (
            <div className="portfolio-actions">
              {([
                ['claims', 'claim'],
                ['badge', 'claimBadge'],
                ['invites', 'generateInvite'],
              ] as const).map(([section, label]) => (
                <Button key={section} variant="outline" onClick={() => {
                  setDestination(section);
                  circle.openLogin();
                }}>{t(label)}</Button>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}

export function InviteLanding({ code }: { code: string }) {
  const t = useTranslations('Portfolio');
  const wallet = useUserWallet();
  const wrongChain = wallet.wrongChain;
  const circle = useCircleWallet();
  return (
    <div className="portfolio-page">
      <SaveInvitation code={code} />
      <header className="market-intro">
        <h1>{t('inviteTitle')}</h1>
        <p>{t('inviteIntro')}</p>
      </header>
      {wrongChain && <WalletNetworkNotice />}
      {wallet.address ? (
        <Invites
          key={wallet.address}
          account={wallet.address}
          wrongChain={wrongChain}
          landingCode={code}
        />
      ) : (
        <section className="surface empty-state page-state portfolio-connect">
          <p>{t('inviteConnect')}</p>
          {circle ? <Button onClick={circle.openLogin}>{t('bindInvite')}</Button> : <WalletButton />}
        </section>
      )}
      <Link className="text-link" href="/portfolio">
        {t('openPortfolio')}
      </Link>
    </div>
  );
}
