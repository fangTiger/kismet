'use client';

import { useTranslations } from 'next-intl';
import {
  Activity,
  Banknote,
  CircuitBoard,
  Coins,
  Globe2,
  Landmark,
  Layers3,
  Trophy,
} from 'lucide-react';
import type { ComponentProps } from 'react';

const categoryIcons = {
  politics: Landmark,
  tech: CircuitBoard,
  technology: CircuitBoard,
  sports: Trophy,
  crypto: Coins,
  finance: Banknote,
  economy: Activity,
  culture: Globe2,
};

export function useCategoryLabel() {
  const categories = useTranslations('Categories');
  const markets = useTranslations('Markets');
  return (category: string | null) => {
    if (!category) return markets('uncategorized');
    const key = category.toLowerCase() as Parameters<typeof categories>[0];
    return categories.has(key) ? categories(key) : category;
  };
}

export function CategoryIcon({
  category,
  ...props
}: { category: string | null } & ComponentProps<typeof Layers3>) {
  const key = category?.toLowerCase() as keyof typeof categoryIcons | undefined;
  const Icon =
    key && Object.hasOwn(categoryIcons, key) ? categoryIcons[key] : Layers3;
  return <Icon aria-hidden="true" {...props} />;
}
