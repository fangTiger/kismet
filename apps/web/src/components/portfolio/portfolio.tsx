'use client';

import { useTranslations } from 'next-intl';
import type { Address } from 'viem';
import { useAccount } from 'wagmi';
import { Link } from '../../i18n/navigation';
import { walletChain } from '../../lib/wallet-config';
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
  const wallet = useAccount();
  return (
    <div className="portfolio-page">
      <header className="market-intro">
        <h1>{t('title')}</h1>
      </header>
      {wallet.isConnected && wallet.address ? (
        <ConnectedPortfolio
          key={wallet.address}
          account={wallet.address}
          deployment={deployment}
          wrongChain={wallet.chainId !== walletChain.id}
        />
      ) : (
        <section className="surface empty-state page-state portfolio-connect">
          <p>{t('connectHelp')}</p>
          <WalletButton />
        </section>
      )}
    </div>
  );
}

export function InviteLanding({ code }: { code: string }) {
  const t = useTranslations('Portfolio');
  const wallet = useAccount();
  const wrongChain = wallet.isConnected && wallet.chainId !== walletChain.id;
  return (
    <div className="portfolio-page">
      <SaveInvitation code={code} />
      <header className="market-intro">
        <h1>{t('inviteTitle')}</h1>
        <p>{t('inviteIntro')}</p>
      </header>
      {wrongChain && <WalletNetworkNotice />}
      {wallet.isConnected && wallet.address ? (
        <Invites
          key={wallet.address}
          account={wallet.address}
          wrongChain={wrongChain}
          landingCode={code}
        />
      ) : (
        <section className="surface empty-state page-state portfolio-connect">
          <p>{t('inviteConnect')}</p>
          <WalletButton />
        </section>
      )}
      <Link className="text-link" href="/portfolio">
        {t('openPortfolio')}
      </Link>
    </div>
  );
}
