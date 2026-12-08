import { randomUUID } from 'node:crypto';
import { httpsMarketImage, isPublicBlobHost } from 'kismet-api';
import { getSharp } from 'next/dist/server/image-optimizer/sharp';
import { OperationError } from '../operations/errors';

const maxBytes = 1024 * 1024;
const formats = {
  'image/png': { extension: 'png', format: 'png' },
  'image/jpeg': { extension: 'jpg', format: 'jpeg' },
  'image/webp': { extension: 'webp', format: 'webp' },
} as const;

async function readImage(request: Request) {
  const message = '图片须为 PNG、JPEG 或 WebP，且不超过 1 MiB';
  if (!request.body || Number(request.headers.get('Content-Length')) > maxBytes)
    throw new OperationError(400, message);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const result = await reader.read();
      if (result.done) break;
      size += result.value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new OperationError(400, message);
      }
      chunks.push(result.value);
    }
  } finally {
    reader.releaseLock();
  }
  const mime = request.headers.get('Content-Type');
  if (!mime || !Object.hasOwn(formats, mime))
    throw new OperationError(400, message);
  const { extension, format } = formats[mime as keyof typeof formats];
  const sharp = getSharp(undefined, undefined);
  try {
    const image = sharp(Buffer.concat(chunks, size), {
      failOn: 'warning',
      limitInputPixels: 256 * 256,
    });
    const metadata = await image.metadata();
    if (
      metadata.format !== format ||
      metadata.width !== 256 ||
      metadata.height !== 256 ||
      (metadata.pages ?? 1) !== 1
    )
      throw new Error('图片格式或尺寸无效');
    // 重编码验证像素数据并去掉随图片上传的附加元数据。
    const bytes = await image.toFormat(format).toBuffer();
    if (bytes.length > maxBytes) throw new Error('图片超过上传限额');
    return { bytes, extension, mime };
  } catch {
    throw new OperationError(400, '图片须为可解码的 256×256 PNG、JPEG 或 WebP');
  }
}

export async function uploadQuestionImage(
  request: Request,
  token: string,
  send: (url: URL, init: RequestInit) => Promise<Response> = fetch,
) {
  const { bytes, extension, mime } = await readImage(request);
  const pathname = `market-images/${randomUUID()}.${extension}`;
  const endpoint = new URL('https://vercel.com/api/blob/');
  endpoint.searchParams.set('pathname', pathname);
  // 与 Vercel Blob 的服务端单次上传协议一致。
  const response = await send(endpoint, {
    method: 'PUT',
    body: new Uint8Array(bytes),
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
    headers: {
      Authorization: `Bearer ${token}`,
      'x-vercel-blob-store-id': token.split('_')[3] ?? '',
      'x-api-version': '13',
      'x-vercel-blob-access': 'public',
      'x-content-type': mime,
      'x-add-random-suffix': '0',
      'x-allow-overwrite': '0',
    },
  }).catch(() => undefined);
  const result: { url?: unknown } | undefined = response?.ok
    ? await response.json().catch(() => undefined)
    : undefined;
  const url = typeof result?.url === 'string' && httpsMarketImage(result.url);
  if (
    !url ||
    !isPublicBlobHost(url.hostname) ||
    url.pathname !== `/${pathname}` ||
    url.search ||
    url.hash
  )
    throw new OperationError(502, '图片存储服务暂时不可用');
  return { url: url.href, pathname };
}
