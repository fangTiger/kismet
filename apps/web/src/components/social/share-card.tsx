'use client';

import Image from 'next/image';
import { ArrowUpRight, Copy, Download, Share2, X } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { Dialog } from 'radix-ui';
import { Button } from '../ui/button';

type ShareDetails = {
  paths: { page: string; image: string };
  caption: string;
  filename: string;
};

export function ShareActions({ paths, caption, filename }: ShareDetails) {
  const t = useTranslations('Share');
  const [feedback, setFeedback] = useState<'copied' | 'copyFailed'>();
  const url = () => new URL(paths.page, window.location.origin).href;
  async function copy() {
    try {
      await navigator.clipboard.writeText(url());
      setFeedback('copied');
    } catch {
      setFeedback('copyFailed');
    }
  }
  function share(event: React.MouseEvent<HTMLAnchorElement>) {
    event.currentTarget.href = `https://x.com/intent/tweet?${new URLSearchParams({ text: caption, url: url() })}`;
  }
  return (
    <>
      <div className="share-actions">
        <Button type="button" variant="outline" onClick={() => void copy()}>
          <Copy size={15} />
          {t('copy')}
        </Button>
        <Button asChild variant="outline">
          <a href={paths.image} download={filename}>
            <Download size={15} />
            {t('download')}
          </a>
        </Button>
        <Button asChild>
          <a
            href="https://x.com/intent/tweet"
            target="_blank"
            rel="noopener noreferrer"
            onClick={share}
          >
            {t('shareOnX')}
            <ArrowUpRight size={15} />
          </a>
        </Button>
      </div>
      {feedback && (
        <p role="status" className="small-copy">
          {t(feedback)}
        </p>
      )}
    </>
  );
}

export function SharePreview({
  image,
  eager = false,
}: {
  image: string;
  eager?: boolean;
}) {
  const t = useTranslations('Share');
  return (
    <Image
      className="share-preview"
      src={image}
      alt={t('preview')}
      width={1200}
      height={630}
      unoptimized
      loading={eager ? 'eager' : 'lazy'}
    />
  );
}

export function ShareCard({
  paths,
  caption,
  filename,
  iconOnly = false,
  emphasized = false,
}: ShareDetails & {
  iconOnly?: boolean;
  emphasized?: boolean;
}) {
  const t = useTranslations('Share');
  return (
    <Dialog.Root>
      <Dialog.Trigger asChild>
        <Button
          variant={emphasized ? 'primary' : 'outline'}
          className={iconOnly ? 'icon-link share-icon' : 'share-trigger'}
          aria-label={t('title')}
          title={t('title')}
        >
          <Share2 size={16} aria-hidden="true" />
          {!iconOnly && t('title')}
        </Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="tutorial-overlay" />
        <Dialog.Content className="share-dialog surface">
          <div className="share-heading">
            <Dialog.Title>{t('title')}</Dialog.Title>
            <Dialog.Close asChild>
              <Button
                variant="ghost"
                className="icon-link"
                aria-label={t('close')}
              >
                <X size={18} />
              </Button>
            </Dialog.Close>
          </div>
          <Dialog.Description className="small-copy">
            {t('description')}
          </Dialog.Description>
          <SharePreview image={paths.image} eager />
          <ShareActions paths={paths} caption={caption} filename={filename} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
