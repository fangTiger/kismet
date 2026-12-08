'use client';

import { useTranslations } from 'next-intl';

export function useCategoryLabel() {
  const categories = useTranslations('Categories');
  const markets = useTranslations('Markets');
  return (category: string | null) => {
    if (!category) return markets('uncategorized');
    const key = category.toLowerCase() as Parameters<typeof categories>[0];
    return categories.has(key) ? categories(key) : category;
  };
}
