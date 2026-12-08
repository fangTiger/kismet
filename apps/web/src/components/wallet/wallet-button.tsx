'use client';

import { ConnectButton } from '@rainbow-me/rainbowkit';
import { Wallet } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useSwitchChain } from 'wagmi';
import { walletChain } from '../../lib/wallet-config';
import { tradeError } from '../../lib/trade/errors';
import { Button } from '../ui/button';
import { useCircleWallet } from './circle-wallet';

export function SwitchNetworkButton({ className }: { className?: string }) {
  const t = useTranslations('Trade');
  const { switchChainAsync, isPending } = useSwitchChain();
  const [error, setError] = useState(false);

  async function switchToArc() {
    setError(false);
    try {
      // 注入连接器遇到未添加的链会调用 wallet_addEthereumChain。
      await switchChainAsync({ chainId: walletChain.id });
    } catch (cause) {
      if (tradeError(cause) !== 'rejected') setError(true);
    }
  }

  return (
    <Button
      variant="outline"
      className={className}
      disabled={isPending}
      title={error ? t('switchFailed') : t('wrongChain')}
      onClick={() => void switchToArc()}
    >
      {error ? t('switchFailed') : t('switchChain')}
    </Button>
  );
}

export function WalletButton({ externalOnly = false }: { externalOnly?: boolean } = {}) {
  const t = useTranslations('Nav');
  const circle = useCircleWallet();
  if (circle?.address && !externalOnly) {
    const address = circle.address;
    return (
      <Button variant="outline" className="wallet-button" onClick={circle.openLogin}>
        <Wallet aria-hidden="true" className="size-4" />
        <span>{address.slice(0, 6)}…{address.slice(-4)}</span>
      </Button>
    );
  }
  return (
    <ConnectButton.Custom>
      {({ account, chain, mounted, openAccountModal, openConnectModal }) => {
        if (mounted && account && chain?.unsupported)
          return <SwitchNetworkButton className="wallet-button" />;
        const connectedAccount = mounted ? account : undefined;
        const walletLabel = connectedAccount ? undefined : t('wallet');
        return (
          <Button
            variant="outline"
            className="wallet-button"
            aria-label={walletLabel}
            disabled={!mounted}
            onClick={account ? openAccountModal : !externalOnly && circle ? circle.openLogin : openConnectModal}
          >
            <Wallet aria-hidden="true" className="size-4" />
            {connectedAccount ? (
              <span>{connectedAccount.displayName}</span>
            ) : (
              <>
                <span className="wallet-button-label-full">{walletLabel}</span>
                <span className="wallet-button-label-short">{t('walletShort')}</span>
              </>
            )}
          </Button>
        );
      }}
    </ConnectButton.Custom>
  );
}
