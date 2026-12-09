// @vitest-environment jsdom
'use client';

import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { ReadResponse } from 'kismet-api';
import en from '../../../messages/en.json';
import { DataProvider } from '../data-provider';
import { Invites } from './invites';
import { ExperienceSummary } from './xp';

const wallet = vi.hoisted(() => ({
  address: '0x0000000000000000000000000000000000000001' as const,
  sign: vi.fn(),
}));
vi.mock('wagmi', () => ({
  useConfig: () => ({}),
  useSignMessage: () => ({ signMessageAsync: wallet.sign }),
}));
vi.mock('wagmi/actions', () => ({
  getAccount: () => ({
    address: wallet.address,
    chainId: 5042002,
    isConnected: true,
  }),
}));

function wrapper({ children }: { children: ReactNode }) {
  return (
    <NextIntlClientProvider messages={en} locale="en" timeZone="UTC">
      <DataProvider>{children}</DataProvider>
    </NextIntlClientProvider>
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('当前周明确标注未结算，并列出已结算周、累计和规则权重', async () => {
  const currentRules = {
    version: 'xp-v2-blitz',
    volumeWeight: '1',
    holdingWeight: '2',
    volumeCap: '2000000000',
    holdingCap: '2000000000',
    blitzWeight: '1',
    blitzCap: '500000000',
    referralThreshold: '100',
    referralBps: 1000,
    referralCap: '1000',
    effectiveAt: '2026-01-01T00:00:00Z',
  };
  const week = {
    xp: '12',
    referralXp: '3',
    totalXp: '15',
    ruleVersion: 'xp-v1',
    volume: '0',
    holdingScore: '0',
    blitzXp: '0',
  };
  const data: ReadResponse<'userXp'> = {
    totalXp: '15',
    currentRules,
    notice: '',
    weeks: [
      {
        ...week,
        week: '2026-08-06',
        estimated: true,
        ruleVersion: 'xp-v2-blitz',
        blitzXp: '5',
      },
      { ...week, week: '2026-07-30', estimated: false },
    ],
  };
  render(<ExperienceSummary data={data} />, { wrapper });
  expect(screen.getByText('Estimated (unsettled)')).toBeVisible();
  expect(screen.getByText('Settled', { exact: true })).toBeVisible();
  expect(screen.getByText('15 XP settled in total')).toBeVisible();
  expect(screen.getByText(/includes 5 Blitz XP/i)).toBeVisible();
  await userEvent.click(screen.getByText('Rules xp-v2-blitz'));
  expect(screen.getByText(/holdings carry weight 2/)).toBeVisible();
  expect(screen.getByText(/Blitz carries weight 1/)).toBeVisible();
});

it('连接钱包不触发签名，点击绑定后才原样签名并显示有成交时的拒绝原因', async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  const message = 'Original authorization\nAddress: Wallet\n';
  const fetchMock = vi.fn(async (path: string) => {
    if (path === '/api/user/nonce') {
      return Response.json({
        nonce: '12'.repeat(16),
        chainId: 5042002,
        message,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      });
    }
    if (path === '/api/user/invite/bind')
      return Response.json(
        { error: 'invitee_has_traded', message: '已有成交记录' },
        { status: 409 },
      );
    return Response.json({
      code: null,
      bound: false,
      bindingValid: false,
      invited: 0,
      validInvitees: 0,
      referralXp: '0',
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  wallet.sign.mockResolvedValue('0xab');
  render(
    <Invites
      account={wallet.address}
      landingCode="testcode"
      wrongChain={false}
    />,
    { wrapper },
  );
  const button = await screen.findByRole('button', {
    name: 'Sign to accept invitation',
  });
  expect(wallet.sign).not.toHaveBeenCalled();
  expect(storage.get('kismet-invitation')).toBe('testcode');
  await userEvent.click(button);
  expect(await screen.findByText(/already has a trade history/)).toBeVisible();
  expect(wallet.sign).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ account: wallet.address, message }),
  );
  expect(
    fetchMock.mock.calls.filter(([path]) => path === '/api/user/invite/bind'),
  ).toHaveLength(1);
});
