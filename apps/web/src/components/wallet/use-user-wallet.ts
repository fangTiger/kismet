'use client';

import { useAccount, useConfig } from 'wagmi';
import { externalTradeExecutor } from '../../lib/trade/external';
import { walletChain } from '../../lib/wallet-config';
import { useTermsGate } from '../compliance/terms-gate';
import { useCircleWallet } from './circle-wallet';

export function useUserWallet() {
  const external = useAccount();
  const circle = useCircleWallet();
  const address =
    circle?.address ?? (external.isConnected ? external.address : undefined);
  return {
    address,
    wrongChain: Boolean(
      address && !circle?.address && external.chainId !== walletChain.id,
    ),
  };
}

export function useUserTradeExecutor() {
  const circle = useCircleWallet();
  const config = useConfig();
  const ensure = useTermsGate();
  return circle?.address
    ? circle.tradeExecutor(ensure)
    : externalTradeExecutor(config, ensure);
}
