import { getDeploymentFromEnv } from 'kismet-sdk';
import { getTranslations } from 'next-intl/server';
import { Portfolio } from '../../../components/portfolio/portfolio';

export async function generateMetadata() {
  const t = await getTranslations('Portfolio');
  return { title: t('title') };
}

export default function PortfolioPage() {
  const { lens, router } = getDeploymentFromEnv().addresses;
  return <Portfolio deployment={{ lens, router }} />;
}
