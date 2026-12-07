import type { ReactNode } from 'react';
import { loadMarketDetails } from '../../../../server/browse/market-pages';

export default async function MarketLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ market: string }>;
}) {
  // 市场存在性检查要早于骨架输出，以便未知地址返回 HTTP 404。
  await loadMarketDetails((await params).market);
  return children;
}
