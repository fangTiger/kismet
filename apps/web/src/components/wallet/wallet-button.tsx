'use client';

import { ConnectButton } from '@rainbow-me/rainbowkit';
import { Wallet } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useSwitchChain } from 'wagmi';
import { walletChain } from '../../lib/wallet-config';
import { tradeError } from '../../lib/trade/errors';
import { Button } from '../ui/button';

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

export function WalletButton() {
  const t = useTranslations('Nav');
  return (
    <ConnectButton.Custom>
      {({ account, chain, mounted, openAccountModal, openConnectModal }) => {
        if (mounted && account && chain?.unsupported)
          return <SwitchNetworkButton className="wallet-button" />;
        return (
          <Button
            variant="outline"
            className="wallet-button"
            disabled={!mounted}
            onClick={account ? openAccountModal : openConnectModal}
          >
            <Wallet aria-hidden="true" className="size-4" />
            <span>
              {mounted && account ? account.displayName : t('wallet')}
            </span>
          </Button>
        );
      }}
    </ConnectButton.Custom>
  );
}
