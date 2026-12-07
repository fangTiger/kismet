import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { notFound } from 'next/navigation';
import { hasLocale, NextIntlClientProvider } from 'next-intl';
import {
  getMessages,
  getTranslations,
  setRequestLocale,
} from 'next-intl/server';
import type { ReactNode } from 'react';
import { DataProvider } from '../../components/data-provider';
import { Freshness } from '../../components/freshness';
import { SiteFooter } from '../../components/site-footer';
import { WalletProvider } from '../../components/wallet/wallet-provider';
import { SiteNavigation } from '../../components/site-navigation';
import { routing, type Locale } from '../../i18n/routing';
import { resolveTheme, themeCookie } from '../../lib/theme';
import '../globals.css';

type LocaleParams = Promise<{ locale: string }>;

export async function generateMetadata({
  params,
}: {
  params: LocaleParams;
}): Promise<Metadata> {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  const t = await getTranslations({ locale, namespace: 'Site' });
  return {
    title: { default: t('name'), template: `%s · ${t('name')}` },
    description: t('description'),
  };
}

export default async function LocaleLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: LocaleParams;
}) {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);
  const [t, messages, cookieStore] = await Promise.all([
    getTranslations('Site'),
    getMessages(),
    cookies(),
  ]);
  const wagmiCookie = cookieStore.get('wagmi.store');
  const theme = resolveTheme(cookieStore.get(themeCookie)?.value);

  return (
    <html lang={locale satisfies Locale} data-theme={theme}>
      <body>
        <NextIntlClientProvider
          locale={locale}
          messages={messages}
          timeZone="UTC"
        >
          <DataProvider>
            <WalletProvider
              cookie={wagmiCookie && `wagmi.store=${wagmiCookie.value}`}
            >
              <a href="#main-content" className="skip-link">
                {t('skip')}
              </a>
              <SiteNavigation initialTheme={theme} />
              <main id="main-content" className="shell main-content">
                <Freshness />
                {children}
              </main>
              <SiteFooter />
            </WalletProvider>
          </DataProvider>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
