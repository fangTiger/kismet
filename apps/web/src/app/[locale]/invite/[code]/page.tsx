import { userWriteEndpoints } from 'kismet-api';
import { getTranslations } from 'next-intl/server';
import { notFound } from 'next/navigation';
import { InviteLanding } from '../../../../components/portfolio/portfolio';

export async function generateMetadata() {
  const t = await getTranslations('Portfolio');
  return { title: t('inviteTitle') };
}

export default async function InvitePage({
  params,
}: {
  params: Promise<{ code: string }>;
}) {
  const { code } = await params;
  if (!userWriteEndpoints.bindInvite.body.shape.code.safeParse(code).success)
    notFound();
  return <InviteLanding key={code} code={code} />;
}
