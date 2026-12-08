import type { Metadata } from 'next';
import { getDeploymentFromEnv } from 'kismet-sdk';
import localFont from 'next/font/local';
import { cookies, headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { hasLocale, NextIntlClientProvider } from 'next-intl';
import {
  getMessages,
  getTranslations,
  setRequestLocale,
} from 'next-intl/server';
import type { ReactNode } from 'react';
import { TermsGate } from '../../components/compliance/terms-gate';
import { isRestrictedRegion } from '../../server/users/region';
import {
  readOfficialTerms,
  readPublishedTerms,
} from '../../server/users/terms';
import { DataProvider } from '../../components/data-provider';
import { Freshness } from '../../components/freshness';
import { TutorialProvider } from '../../components/market/tutorial';
import { SiteFooter } from '../../components/site-footer';
import { WalletProvider } from '../../components/wallet/wallet-provider';
import { SiteNavigation } from '../../components/site-navigation';
import { routing, type Locale } from '../../i18n/routing';
import { resolveTheme, themeCookie } from '../../lib/theme';
import '../globals.css';

const inter = localFont({
  src: [
    { path: '../fonts/inter-latin-ext-wght-normal.woff2' },
    { path: '../fonts/inter-latin-wght-normal.woff2' },
  ],
  weight: '100 900',
  display: 'swap',
  adjustFontFallback: 'Arial',
  variable: '--font-inter',
});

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
  const [t, messages, cookieStore, requestHeaders] = await Promise.all([
    getTranslations('Site'),
    getMessages(),
    cookies(),
    headers(),
  ]);
  const wagmiCookie = cookieStore.get('wagmi.store');
  const theme = resolveTheme(cookieStore.get(themeCookie)?.value);

  if (isRestrictedRegion({ headers: requestHeaders })) {
    return (
      <html lang={locale} data-theme={theme} className={inter.variable}>
        <body>
          <NextIntlClientProvider
            locale={locale}
            messages={messages}
            timeZone="UTC"
          >
            <DataProvider>
              <main className="shell main-content">{children}</main>
            </DataProvider>
          </NextIntlClientProvider>
        </body>
      </html>
    );
  }

  const published = readPublishedTerms();
  const official = readOfficialTerms();
  const terms =
    official?.version === published.version &&
    official.contentHash === published.contentHash
      ? official
      : undefined;

  return (
    <html
      lang={locale satisfies Locale}
      data-theme={theme}
      className={inter.variable}
    >
      <body>
        <NextIntlClientProvider
          locale={locale}
          messages={messages}
          timeZone="UTC"
        >
          <DataProvider>
            <WalletProvider
              collateral={getDeploymentFromEnv().config.collateral}
              circleSession={cookieStore.has('__Host-kismet-circle')}
              cookie={wagmiCookie && `wagmi.store=${wagmiCookie.value}`}
            >
              <TermsGate official={terms}>
                <TutorialProvider>
                  <a href="#main-content" className="skip-link">
                    {t('skip')}
                  </a>
                  <SiteNavigation initialTheme={theme} />
                  <main id="main-content" className="shell main-content">
                    <Freshness />
                    {children}
                  </main>
                  <SiteFooter />
                </TutorialProvider>
              </TermsGate>
            </WalletProvider>
          </DataProvider>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
