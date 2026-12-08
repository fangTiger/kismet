// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { requireTermsConsent } from './terms-consent';

const address = '0x0000000000000000000000000000000000000001';
const official = { version: 'v1', contentHash: `0x${'1'.repeat(64)}` as const };
const accepted = { ...official, acceptedAt: '2026-12-08T00:00:00.000Z' };

afterEach(() => vi.unstubAllGlobals());

it('先查版本与哈希，勾选后才签名并提交，已同意时直接继续', async () => {
  const setItem = vi.fn();
  vi.stubGlobal('localStorage', { setItem });
  const read = vi
    .fn()
    .mockResolvedValueOnce({ accepted: true, contentHash: '0xold' })
    .mockResolvedValueOnce({ accepted: true, ...accepted });
  const confirm = vi.fn().mockResolvedValue(true);
  const post = vi
    .fn()
    .mockResolvedValueOnce({
      nonce: 'nonce',
      chainId: 5042002,
      message: 'terms',
    })
    .mockResolvedValueOnce(accepted);
  const sign = vi.fn().mockResolvedValue('0x1234');
  const checkWallet = vi.fn();
  await requireTermsConsent(address, official, {
    read,
    confirm,
    post,
    sign,
    checkWallet,
  });
  expect(confirm).toHaveBeenCalledOnce();
  expect(post).toHaveBeenNthCalledWith(1, 'requestNonce', {
    address,
    purpose: 'terms_consent',
    ...official,
  });
  expect(sign).toHaveBeenCalledWith('terms', 5042002, 'nonce');
  expect(post).toHaveBeenNthCalledWith(2, 'acceptTerms', {
    address,
    ...official,
    nonce: 'nonce',
    chainId: 5042002,
    signature: '0x1234',
  });
  expect(setItem).toHaveBeenCalledWith(
    `kismet:terms:${address}:v1`,
    JSON.stringify({
      contentHash: official.contentHash,
      acceptedAt: accepted.acceptedAt,
    }),
  );
  await requireTermsConsent(address, official, {
    read,
    confirm,
    post,
    sign,
    checkWallet,
  });
  expect(sign).toHaveBeenCalledOnce();
});

it('用户取消时不请求 nonce 或签名', async () => {
  const post = vi.fn();
  const sign = vi.fn();
  await expect(
    requireTermsConsent(address, official, {
      read: vi.fn().mockResolvedValue({ accepted: false }),
      confirm: vi.fn().mockResolvedValue(false),
      post,
      sign,
      checkWallet: vi.fn(),
    }),
  ).rejects.toMatchObject({ issue: 'termsDeclined' });
  expect(post).not.toHaveBeenCalled();
  expect(sign).not.toHaveBeenCalled();
});
