'use client';

import { adminEndpoints } from 'kismet-api';
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { adminApi, AdminApiError } from './api';
import { AdminError, useAdminQuery } from './shared';

const endpoint = adminEndpoints.uploadQuestionImage;
const accepted: readonly string[] = endpoint.binaryBody.mediaTypes;

async function cropImage(file: File) {
  if (!accepted.includes(file.type) || file.size > 1024 * 1024)
    throw new Error();
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 256;
    const context = canvas.getContext('2d');
    if (!context) throw new Error();
    const size = Math.min(bitmap.width, bitmap.height);
    context.drawImage(
      bitmap,
      (bitmap.width - size) / 2,
      (bitmap.height - size) / 2,
      size,
      size,
      0,
      0,
      256,
      256,
    );
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error())),
        file.type,
        0.92,
      ),
    );
  } finally {
    bitmap.close();
  }
}

export function QuestionImageInput({
  actor,
  onChange,
  onBusy,
}: {
  actor: string;
  onChange: (value: string) => void;
  onBusy: (value: boolean) => void;
}) {
  const t = useTranslations('Admin');
  const config = useAdminQuery(
    ['questionImage', actor],
    () => adminApi('questionImageConfig'),
    60_000,
  );
  const [busy, setBusy] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const [error, setError] = useState<unknown>();

  async function upload(file: File) {
    setBusy(true);
    onBusy(true);
    setInvalid(false);
    setError(undefined);
    try {
      const image = await cropImage(file).catch(() => undefined);
      if (!image || image.size > 1024 * 1024) {
        setInvalid(true);
        return;
      }
      const response = await fetch(endpoint.path, {
        method: 'POST',
        headers: { 'Content-Type': image.type },
        body: image,
        signal: AbortSignal.timeout(25_000),
      });
      const data = await response.json();
      if (!response.ok) throw new AdminApiError(response.status, data.error);
      onChange(endpoint.response.parse(data).url);
    } catch (cause) {
      setError(cause);
    } finally {
      setBusy(false);
      onBusy(false);
    }
  }

  if (!config.data?.enabled) return null;
  return (
    <div className="admin-field">
      <label className="admin-field">
        {t('uploadImage')}
        <input
          type="file"
          accept={accepted.join(',')}
          disabled={busy}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (file) void upload(file);
          }}
        />
      </label>
      {busy && <small role="status">{t('loading')}</small>}
      {invalid && <small role="alert">{t('invalidUploadImage')}</small>}
      <AdminError error={error} />
    </div>
  );
}
