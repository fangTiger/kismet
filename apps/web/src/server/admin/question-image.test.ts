import { expect, it, vi } from 'vitest';
import { getSharp } from 'next/dist/server/image-optimizer/sharp';
import { uploadQuestionImage } from './question-image';

const sharp = getSharp(undefined, undefined);
const png = (size = 256) =>
  sharp({
    create: { width: size, height: size, channels: 3, background: '#158475' },
  })
    .png()
    .toBuffer();

it('拒绝伪造类型、错误像素及超过 1 MiB 的图片', async () => {
  const send = vi.fn();
  for (const [body, type] of [
    [await png(), 'image/jpeg'],
    [await png(120), 'image/png'],
    [(await png()).subarray(0, 24), 'image/png'],
    [Buffer.alloc(1024 * 1024 + 1), 'image/png'],
  ] as const) {
    const request = new Request('https://example.test', {
      method: 'POST',
      body: Uint8Array.from(body),
      headers: { 'Content-Type': type },
    });
    await expect(
      uploadQuestionImage(request, 'test-token', send),
    ).rejects.toMatchObject({ status: 400 });
  }
  expect(send).not.toHaveBeenCalled();
});

it('上传匹配的公开 Blob 路径并返回可保存的地址', async () => {
  const send = vi.fn(async (url: URL) => {
    const pathname = url.searchParams.get('pathname');
    expect(pathname).toMatch(/^market-images\/[\da-f-]+\.png$/);
    return Response.json({
      url: `https://test-store.public.blob.vercel-storage.com/${pathname}`,
    });
  });
  const request = new Request('https://example.test', {
    method: 'POST',
    body: Uint8Array.from(await png()),
    headers: { 'Content-Type': 'image/png' },
  });
  expect(await uploadQuestionImage(request, 'test-token', send)).toMatchObject({
    url: expect.stringContaining(
      'https://test-store.public.blob.vercel-storage.com/market-images/',
    ),
  });
  expect(send.mock.calls[0][0].origin).toBe('https://vercel.com');
});
