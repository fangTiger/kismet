import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

export default async function SecondaryPage({
  params,
}: {
  params: Promise<{ rest: string[] }>;
}) {
  const {
    rest: [path, ...extra],
  } = await params;
  if (extra.length) notFound();
  const [site, nav] = await Promise.all([
    getTranslations('Site'),
    getTranslations('Nav'),
  ]);
  const title = {
    leaderboard: nav('leaderboard'),
    account: nav('account'),
    terms: site('terms'),
    risk: site('risk'),
  };
  if (!path || !Object.hasOwn(title, path)) notFound();
  return (
    <section className="surface empty-state page-state">
      <h1>{title[path as keyof typeof title]}</h1>
      <p>{site('pending')}</p>
    </section>
  );
}
