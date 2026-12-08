import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { getDeploymentFromEnv } from 'kismet-sdk';
import { addressSchema, readEndpoints } from 'kismet-api';
import { hasLocale } from 'next-intl';
import { cache } from 'react';
import { routing, type Locale } from '../../i18n/routing';
import { ApiError } from '../api/http';
import { withReadSnapshot } from '../db/client';
import { getLeaderboard } from '../read/rewards';

export function shareLocale(input: string): Locale {
  if (!hasLocale(routing.locales, input)) notFound();
  return input;
}

type XpShareSearch = { scope?: unknown; week?: unknown };

export function xpShareSelection(
  address: string,
  { scope, week }: XpShareSearch,
) {
  const viewer = addressSchema.safeParse(address).data;
  const shareId = /^[0-9a-f]{64}$/.test(address) ? address : undefined;
  const parsed = readEndpoints.leaderboard.query.safeParse({
    scope: scope ?? 'total',
    week,
    viewer,
  });
  if (
    !parsed.success ||
    (!viewer && !shareId) ||
    (parsed.data.scope === 'total' && parsed.data.week)
  )
    notFound();
  return { ...parsed.data, address: viewer ?? address };
}

export const loadXpShare = cache(
  async (address: string, scope: 'total' | 'week', week?: string) => {
    const viewer = addressSchema.safeParse(address).data;
    try {
      const data = await withReadSnapshot((db) =>
        getLeaderboard(
          db,
          getDeploymentFromEnv(),
          { viewer, scope, week },
          undefined,
          viewer ? undefined : address,
        ),
      );
      if (!data.viewerEntry && !viewer) notFound();
      return data.viewerEntry;
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) notFound();
      throw error;
    }
  },
);

export async function shareMetadata(
  locale: Locale,
  paths: { page: string; image: string },
  title: string,
  description: string,
): Promise<Metadata> {
  const request = await headers();
  const host = request.get('host');
  const protocol =
    request.get('x-forwarded-proto') === 'http' ? 'http' : 'https';
  const metadataBase = new URL(
    process.env.KISMET_PUBLIC_ORIGIN ??
      (host && /^[a-z0-9.:[\]-]+$/i.test(host)
        ? `${protocol}://${host}`
        : 'http://localhost:3000'),
  );
  const images = [
    {
      url: paths.image,
      width: 1200,
      height: 630,
      alt: title,
      type: 'image/png',
    },
  ];
  return {
    title,
    description,
    metadataBase,
    alternates: { canonical: paths.page },
    openGraph: {
      title,
      description,
      siteName: 'Kismet',
      type: 'website',
      locale: locale === 'zh' ? 'zh_CN' : 'en_US',
      url: paths.page,
      images,
    },
    twitter: { card: 'summary_large_image', title, description, images },
  };
}
