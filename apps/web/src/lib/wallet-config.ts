import { connectorsForWallets } from '@rainbow-me/rainbowkit';
import {
  injectedWallet,
  walletConnectWallet,
} from '@rainbow-me/rainbowkit/wallets';
import { createArcTestnet } from 'kismet-sdk';
import { cookieStorage, createConfig, createStorage, http } from 'wagmi';

// 钱包添加链时使用公开 Arc RPC，应用读链使用同源代理。
export const walletChain = createArcTestnet({ env: {} });

export function createWalletConfig(
  projectId = process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID,
) {
  const id = projectId?.trim();
  const connectors = connectorsForWallets(
    [
      {
        groupName: 'Wallets',
        wallets: id ? [injectedWallet, walletConnectWallet] : [injectedWallet],
      },
    ],
    { appName: 'Kismet', projectId: id ?? '' },
  );

  return createConfig({
    connectors,
    chains: [walletChain],
    transports: { [walletChain.id]: http('/api/rpc', { retryCount: 0 }) },
    storage: createStorage({ storage: cookieStorage }),
    ssr: true,
  });
}
