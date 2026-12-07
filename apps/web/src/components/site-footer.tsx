import { ExternalLink } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import { Link } from '../i18n/navigation';

export async function SiteFooter() {
  const t = await getTranslations('Site');
  return (
    <footer className="site-footer">
      <div className="shell footer-inner">
        <span className="footer-brand">{t('name')}</span>
        <div className="footer-links">
          <Link href="/terms">{t('terms')}</Link>
          <Link href="/risk">{t('risk')}</Link>
          <a
            href="https://github.com/fangTiger/kismet"
            target="_blank"
            rel="noopener noreferrer"
          >
            {t('github')}
            <ExternalLink aria-hidden="true" className="size-3" />
          </a>
        </div>
      </div>
    </footer>
  );
}
