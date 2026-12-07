// @vitest-environment jsdom
'use client';

import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, expect, it, vi } from 'vitest';
import en from '../../../messages/en.json';
import { rememberUserMinBlock } from '../../lib/read-api';
import { TermsGate, useTermsGate } from './terms-gate';

const wallet = vi.hoisted(() => ({
  address: '0x0000000000000000000000000000000000000001' as const,
  chainId: 5042002,
  isConnected: true,
  sign: vi.fn(),
}));
vi.mock('wagmi', () => ({ useConfig: () => ({}) }));
vi.mock('wagmi/actions', () => ({
  getAccount: () => wallet,
  signMessage: wallet.sign,
}));
vi.mock('../../i18n/navigation', () => ({
  Link: ({ href, children }: { href: string; children: string }) => (
    <a href={href}>{children}</a>
  ),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('首次操作弹窗要求勾选和签名，服务端确认后才恢复原操作', async () => {
  const user = userEvent.setup();
  const resume = vi.fn();
  const official = {
    version: 'v1',
    contentHash: `0x${'1'.repeat(64)}` as const,
  };
  const timestamp = '2026-12-08T00:00:00.000Z';
  const nonce = 'f'.repeat(32);
  const signature = `0x${'2'.repeat(130)}`;
  let accepted = false;
  wallet.sign.mockResolvedValue(signature);
  const fetch = vi.fn(async (path: string) => {
    if (path.startsWith('/api/users/'))
      return Response.json({
        version: 'v1',
        accepted,
        contentHash: accepted ? official.contentHash : null,
        acceptedAt: accepted ? timestamp : null,
      });
    if (path.endsWith('/nonce'))
      return Response.json({
        message: 'Official terms',
        nonce,
        chainId: 5042002,
        expiresAt: timestamp,
      });
    accepted = true;
    return Response.json({ ...official, acceptedAt: timestamp });
  });
  rememberUserMinBlock(wallet.address, 999n);
  vi.stubGlobal('fetch', fetch);
  vi.stubGlobal('localStorage', { setItem: vi.fn() });

  function Transaction() {
    const requireConsent = useTermsGate();
    return (
      <button
        onClick={() => void requireConsent(wallet.address).then(() => resume())}
      >
        Buy
      </button>
    );
  }

  render(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      <TermsGate official={official}>
        <Transaction />
      </TermsGate>
    </NextIntlClientProvider>,
  );
  await user.click(screen.getByRole('button', { name: 'Buy' }));
  const dialog = await screen.findByRole('dialog');
  const sign = within(dialog).getByRole('button', {
    name: 'Sign and continue',
  });
  expect(sign).toBeDisabled();
  expect(wallet.sign).not.toHaveBeenCalled();
  expect(resume).not.toHaveBeenCalled();
  await user.click(within(dialog).getByRole('checkbox'));
  await user.click(sign);
  expect(wallet.sign).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ message: 'Official terms' }),
  );
  expect(resume).toHaveBeenCalledOnce();
  await user.click(screen.getByRole('button', { name: 'Buy' }));
  expect(resume).toHaveBeenCalledTimes(2);
  expect(wallet.sign).toHaveBeenCalledOnce();
  const reads = fetch.mock.calls.filter(([path]) =>
    path.startsWith('/api/users/'),
  );
  expect(reads).toHaveLength(2);
  expect(reads.map(([path]) => path)).toEqual(
    Array(2).fill(
      `/api/users/${wallet.address}/terms?version=v1&contentHash=${official.contentHash}`,
    ),
  );
  expect(screen.queryByRole('dialog')).toBeNull();
});
