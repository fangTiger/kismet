'use client';

import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Button } from '../ui/button';

export function NonceRecoveryButton({
  abandon,
  disabled,
  onAbandon,
}: {
  abandon: () => boolean;
  disabled?: boolean;
  onAbandon?: () => void;
}) {
  const t = useTranslations('Trade');
  const [dismissed, setDismissed] = useState<() => boolean>();
  if (dismissed === abandon) return null;
  return (
    <Button
      type="button"
      variant="outline"
      disabled={disabled}
      onClick={() => {
        if (!window.confirm(t('confirmAbandonUnknown'))) return;
        const cleared = abandon();
        setDismissed(() => abandon);
        if (cleared) onAbandon?.();
      }}
    >
      {t(onAbandon ? 'abandonAndSubmit' : 'abandonUnknown')}
    </Button>
  );
}
