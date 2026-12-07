import { cookies, headers } from 'next/headers';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { WalletProvider } from '../../../../components/wallet/wallet-provider';
import { isRestrictedRegion } from '../../../../server/users/region';

export async function generateMetadata() {
  const t = await getTranslations('Admin');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function AdminLayout({ children }: { children: ReactNode }) {
  if (
    process.env.ADMIN_ALLOW_RESTRICTED === 'true' &&
    isRestrictedRegion({ headers: await headers() })
  ) {
    // 受限根布局没有钱包，只在已放行的运营页面提供 SIWE 所需的钱包上下文。
    const wagmiCookie = (await cookies()).get('wagmi.store');
    return (
      <WalletProvider cookie={wagmiCookie && `wagmi.store=${wagmiCookie.value}`}>
        {children}
      </WalletProvider>
    );
  }
  return children;
}
