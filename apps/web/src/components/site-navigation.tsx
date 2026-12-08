'use client';

import {
  BadgeCheck,
  ChevronDown,
  CircleUserRound,
  Languages,
  Layers3,
  Monitor,
  Search,
  Sparkles,
  Moon,
  Sun,
  Trophy,
} from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';
import { DropdownMenu } from 'radix-ui';
import { Link, usePathname, useRouter } from '../i18n/navigation';
import { themeCookie, themes, type Theme } from '../lib/theme';
import { Button } from './ui/button';
import { TutorialButton } from './market/tutorial';
import { WalletButton } from './wallet/wallet-button';

const links = [
  { href: '/', label: 'markets', icon: Layers3 },
  { href: '/leaderboard', label: 'leaderboard', icon: Trophy },
  { href: '/portfolio', label: 'account', icon: CircleUserRound },
] as const;

export function SiteNavigation({ initialTheme }: { initialTheme: Theme }) {
  const locale = useLocale();
  const t = useTranslations('Nav');
  const site = useTranslations('Site');
  const pathname = usePathname();
  const router = useRouter();

  function searchMarkets(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const q = String(new FormData(event.currentTarget).get('q') ?? '').trim();
    router.push({ pathname: '/', ...(q && { query: { q } }) });
  }
  const active = (href: string) =>
    href === '/'
      ? pathname === '/' || pathname.startsWith('/markets/')
      : pathname === href;
  const [theme, setTheme] = useState(initialTheme);
  const ThemeIcon = theme === 'light' ? Sun : theme === 'dark' ? Moon : Monitor;

  function changeTheme(next: Theme) {
    setTheme(next);
    document.documentElement.dataset.theme = next;
    document.cookie = `${themeCookie}=${next}; Path=/; Max-Age=31536000; SameSite=Lax`;
  }

  return (
    <>
      <div className="testnet-banner">
        <BadgeCheck aria-hidden="true" className="size-3.5" />
        {site('testnet')}
      </div>
      <header className="site-header">
        <div className="shell header-inner">
          <Link href="/" className="wordmark" aria-label={site('name')}>
            <span className="brand-mark" aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
            {site('name')}
          </Link>
          <nav className="desktop-nav" aria-label={t('primary')}>
            {[
              ...links.slice(0, 2),
              { href: '/portfolio#xp', label: 'xp' as const },
              links[2],
            ].map(({ href, label }) => (
              <Link
                key={href}
                href={href}
                aria-current={active(href) ? 'page' : undefined}
              >
                {label === 'xp' && <Sparkles size={13} aria-hidden="true" />}
                {t(label)}
              </Link>
            ))}
          </nav>
          <form
            className="header-search"
            role="search"
            onSubmit={searchMarkets}
          >
            <button type="submit" aria-label={t('searchAction')}>
              <Search size={16} />
            </button>
            <input
              type="search"
              name="q"
              aria-label={t('search')}
              placeholder={t('search')}
              maxLength={120}
            />
          </form>
          <div className="header-controls">
            <TutorialButton />
            <Link
              href={pathname}
              locale={locale === 'zh' ? 'en' : 'zh'}
              className="icon-link language-link"
              title={t('language')}
              aria-label={t('language')}
            >
              <Languages aria-hidden="true" className="size-4" />
              <span>{t('languageShort')}</span>
            </Link>
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <Button
                  variant="ghost"
                  className="icon-link px-2.5"
                  aria-label={t('theme')}
                  title={t('theme')}
                >
                  <ThemeIcon aria-hidden="true" className="size-[18px]" />
                  <ChevronDown
                    aria-hidden="true"
                    className="theme-chevron size-3"
                  />
                </Button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  className="theme-menu"
                  align="end"
                  sideOffset={8}
                  aria-label={t('theme')}
                >
                  <DropdownMenu.RadioGroup
                    value={theme}
                    onValueChange={(value) => changeTheme(value as Theme)}
                  >
                    {themes.map((option) => (
                      <DropdownMenu.RadioItem
                        key={option}
                        value={option}
                        className="theme-option"
                      >
                        {t(option)}
                        <DropdownMenu.ItemIndicator>
                          <BadgeCheck aria-hidden="true" className="size-4" />
                        </DropdownMenu.ItemIndicator>
                      </DropdownMenu.RadioItem>
                    ))}
                  </DropdownMenu.RadioGroup>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
            <WalletButton />
          </div>
        </div>
      </header>
      <nav className="mobile-nav" aria-label={t('mobile')}>
        {links.map(({ href, label, icon: Icon }) => (
          <Link
            key={href}
            href={href}
            aria-current={active(href) ? 'page' : undefined}
          >
            <Icon aria-hidden="true" className="size-5" />
            {t(label)}
          </Link>
        ))}
      </nav>
    </>
  );
}
