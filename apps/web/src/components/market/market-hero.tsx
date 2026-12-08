'use client';

import {
  ArrowRight,
  BookOpen,
  CircleDollarSign,
  Sparkles,
  Trophy,
  Wallet,
} from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { Link } from '../../i18n/navigation';
import { formatMarketMoney } from '../../lib/format';
import {
  marketTitle,
  outcomeName,
  type MarketSummary,
} from '../../lib/market-data';
import { MarketIcon, TimeRing } from './market-visuals';
import { TutorialButton } from './tutorial';
import { useCircleWallet } from '../wallet/circle-wallet';

export function MarketHero({ featured }: { featured?: MarketSummary }) {
  const locale = useLocale();
  const t = useTranslations('Markets');
  const circle = useCircleWallet();
  const title = featured && marketTitle(featured, locale);
  const outcomes =
    featured &&
    [...featured.outcomes]
      .sort((a, b) => Number(BigInt(b.marketCap) - BigInt(a.marketCap)))
      .slice(0, 2);
  return (
    <>
      <section className="market-hero" aria-labelledby="home-title">
        <h1 id="home-title" className="sr-only">
          {t('title')}
        </h1>
        <article className="hero-featured">
          <div className="featured-orbits" aria-hidden="true">
            <i />
            <i />
            <i />
            <i />
            <div>
              <span>K</span>
            </div>
          </div>
          <div className="hero-featured-content">
            <div className="hero-eyebrow">
              <i /> {t('featured')}
            </div>
            {featured && title ? (
              <>
                <div className="featured-title">
                  <MarketIcon title={title} uri={featured.imageUri} category={featured.category} />
                  <h2>{title}</h2>
                </div>
                <div className="featured-outcomes">
                  {outcomes?.map((outcome) => (
                    <div key={outcome.tokenId}>
                      <span>{outcomeName(outcome, locale)}</span>
                      <strong>
                        {formatMarketMoney(outcome.marketCap, locale)}
                      </strong>
                    </div>
                  ))}
                </div>
                <div className="featured-actions">
                  <Link
                    className="hero-cta"
                    href={`/markets/${featured.market}`}
                  >
                    {t('trade')} <ArrowRight size={16} />
                  </Link>
                  <TimeRing
                    start={featured.timestampStart}
                    target={featured.timestampEnd}
                    status={featured.status}
                  />
                </div>
              </>
            ) : (
              <>
                <h2>{t('featuredEmpty')}</h2>
                <p>{t('featuredEmptyNote')}</p>
              </>
            )}
          </div>
        </article>
        <article className="hero-xp">
          <div className="xp-decoration" aria-hidden="true">
            <i />
            <i />
            <i />
            <Trophy />
          </div>
          <div className="hero-eyebrow">
            <Sparkles size={14} /> XP
          </div>
          <h2>{t('xpTitle')}</h2>
          <p>{t('xpCopy')}</p>
          <Link className="hero-mini-cta" href="/xp#rankings">
            {t('leaderboard')} <ArrowRight size={14} />
          </Link>
        </article>
        <TutorialButton className="hero-small hero-guide">
          <span className="hero-small-icon">
            <BookOpen size={19} />
          </span>
          <span>
            <strong>{t('learn')}</strong>
            <small>{t('learnTitle')}</small>
          </span>
          <ArrowRight className="hero-small-arrow" size={15} />
        </TutorialButton>
        <article className="hero-small hero-wallet">
          <span className="hero-small-icon">
            {circle ? (
              <button
                type="button"
                title={t('faucetTitle')}
                aria-label={t('faucetTitle')}
                onClick={circle.openLogin}
              >
                <Wallet size={19} />
              </button>
            ) : (
              <Wallet size={19} />
            )}
          </span>
          <div>
            <strong>{t('faucetTitle')}</strong>
            <a
              href="https://faucet.circle.com"
              target="_blank"
              rel="noopener noreferrer"
            >
              {t('faucetCopy')} <ArrowRight size={13} />
            </a>
          </div>
        </article>
      </section>
      <section className="xp-banner">
        <span className="xp-banner-icon">
          <CircleDollarSign size={24} aria-hidden="true" />
        </span>
        <div>
          <h2>{t('weeklyTitle')}</h2>
          <p>{t('weeklyCopy')}</p>
        </div>
        <Link
          className="hero-mini-cta"
          href={{ pathname: '/xp', query: { rules: '1' } }}
        >
          {t('xpRules')} <ArrowRight size={14} />
        </Link>
      </section>
    </>
  );
}
