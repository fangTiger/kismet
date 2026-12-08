'use client';

import { BadgeCheck, BookOpen, ExternalLink } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { Link } from '../i18n/navigation';

export function SiteFooter() {
  const t = useTranslations('Site');
  const locale = useLocale();
  const [time, setTime] = useState('');
  useEffect(() => {
    const formatter = new Intl.DateTimeFormat(locale, {
      timeStyle: 'medium',
      hourCycle: 'h23',
    });
    const update = () => setTime(formatter.format(new Date()));
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [locale]);

  return (
    <footer className="site-footer">
      <div className="footer-inner">
        <div className="footer-status">
          <span className="footer-testnet">
            <BadgeCheck aria-hidden="true" size={13} /> {t('testnet')}
          </span>
          <span>
            <i aria-hidden="true" /> <time>{time || '––:––:––'}</time>{' '}
            {t('localTime')}
          </span>
          <span>{t('language')}</span>
        </div>
        <div className="footer-links">
          <Link href="/terms">{t('terms')}</Link>
          <Link href="/risk">{t('risk')}</Link>
          <a
            href="https://github.com/fangTiger/kismet/tree/main/docs"
            target="_blank"
            rel="noopener noreferrer"
          >
            <BookOpen aria-hidden="true" size={13} /> {t('docs')}
          </a>
          <a
            href="https://github.com/fangTiger/kismet"
            target="_blank"
            rel="noopener noreferrer"
          >
            {t('github')} <ExternalLink aria-hidden="true" size={12} />
          </a>
        </div>
      </div>
    </footer>
  );
}
