'use client';

import {
  RainbowKitProvider,
  darkTheme,
  lightTheme,
} from '@rainbow-me/rainbowkit';
import { useLocale } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { cookieToInitialState, WagmiProvider } from 'wagmi';
import type { Address } from 'viem';
import { CircleWalletProvider } from './circle-wallet';
import { createWalletConfig } from '../../lib/wallet-config';

const theme = {
  lightMode: lightTheme({ accentColor: '#176349' }),
  darkMode: darkTheme({
    accentColor: '#9cdeb4',
    accentColorForeground: '#102b1d',
  }),
};

export function WalletProvider({
  cookie,
  circleSession,
  collateral,
  children,
}: {
  cookie?: string;
  circleSession?: boolean;
  collateral?: Address;
  children: ReactNode;
}) {
  const locale = useLocale();
  const [{ config, initialState }] = useState(() => {
    const config = createWalletConfig();
    try {
      return { config, initialState: cookieToInitialState(config, cookie) };
    } catch {
      // 无效或旧版本的 cookie 由钱包重新建立连接。
      return { config };
    }
  });
  return (
    <WagmiProvider config={config} initialState={initialState}>
      <RainbowKitProvider
        locale={locale === 'zh' ? 'zh-CN' : 'en-US'}
        theme={theme}
        modalSize="compact"
      >
        <CircleWalletProvider appId={process.env.NEXT_PUBLIC_CIRCLE_APP_ID} restore={Boolean(circleSession)} collateral={collateral}>
          {children}
        </CircleWalletProvider>
      </RainbowKitProvider>
    </WagmiProvider>
  );
}
