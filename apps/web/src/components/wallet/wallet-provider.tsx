'use client';

import {
  RainbowKitProvider,
  darkTheme,
  lightTheme,
} from '@rainbow-me/rainbowkit';
import { useLocale } from 'next-intl';
import { useState, type ReactNode } from 'react';
import { cookieToInitialState, WagmiProvider } from 'wagmi';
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
  children,
}: {
  cookie?: string;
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
        {children}
      </RainbowKitProvider>
    </WagmiProvider>
  );
}
