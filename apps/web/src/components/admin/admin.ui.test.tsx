// @vitest-environment jsdom
'use client';

import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import en from '../../../messages/en.json';
import { DataProvider } from '../data-provider';
import { AdminConsole } from './admin-console';
import { AlertsPanel } from './alerts-panel';

const address = '0x0000000000000000000000000000000000000001';
const hash = `0x${'1'.repeat(64)}`;
const fingerprint = `0x${'2'.repeat(64)}`;
const zeroAddress = '0x0000000000000000000000000000000000000000';
const sign = vi.hoisted(() => vi.fn());
vi.mock('wagmi', () => ({
  useAccount: () => ({
    address: '0x0000000000000000000000000000000000000001',
    chainId: 5042002,
    isConnected: true,
  }),
  useConfig: () => ({}),
  useSignMessage: () => ({ signMessageAsync: sign }),
}));
vi.mock('../wallet/wallet-button', () => ({
  WalletButton: () => null,
  SwitchNetworkButton: () => null,
}));
vi.mock('wagmi/actions', () => ({
  getAccount: () => ({
    address: '0x0000000000000000000000000000000000000001',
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

function api(handler: (path: string, init?: RequestInit) => Response) {
  const fetch = vi.fn((path: string, init?: RequestInit) =>
    Promise.resolve(handler(path, init)),
  );
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('长告警主体可查看全文，并保留确认按钮', async () => {
  const subject = 'long-market-subject-'.repeat(14);
  const seenAt = '2026-01-01T00:00:00.000Z';
  const fetch = api((path) => Response.json(path.includes('/solvency')
    ? { items: [], blockNumber: null }
    : path.endsWith('/acknowledge') ? { id: 1, acknowledged: true }
    : { items: [{ id: 1, level: 'warning', type: 'solvency-unknown', subject,
      details: {}, count: 1, firstSeenAt: seenAt, lastSeenAt: seenAt,
      lastNotifiedAt: null, acknowledgedAt: null, acknowledgedBy: null }] }));
  render(<AlertsPanel actor={address} />, { wrapper });
  expect(await screen.findByTitle(subject)).toHaveTextContent(subject);
  await userEvent.setup().click(screen.getByRole('button', { name: 'Acknowledge' }));
  expect(fetch).toHaveBeenCalledWith('/api/admin/alerts/1/acknowledge', expect.objectContaining({ method: 'POST' }));
});

it('非白名单 API 返回 403 后显示无权限且不请求签名', async () => {
  const user = userEvent.setup();
  api((path) =>
    path.endsWith('/session')
      ? Response.json({ error: 'unauthorized' }, { status: 401 })
      : Response.json({ error: 'forbidden' }, { status: 403 }),
  );
  render(<AdminConsole section="questions" />, { wrapper });
  await user.click(
    await screen.findByRole('button', { name: 'Sign in with wallet' }),
  );
  expect(
    await screen.findByRole('heading', { name: 'Access denied' }),
  ).toBeVisible();
  expect(sign).not.toHaveBeenCalled();
});

it('先预览并回显判定参数，明确确认后才提交并读取 pending 状态', async () => {
  const user = userEvent.setup();
  const evidenceUri = 'https://example.test/report';
  const input = {
    action: 'resolve',
    questionId: hash,
    answer: '1',
    evidenceUri,
  };
  const fetch = api((path) => {
    if (path.endsWith('/session')) return Response.json({ address });
    if (path.includes('/status?'))
      return Response.json({
        status: 'confirmed',
        txHash: hash,
        resolvedAt: '10',
        disputeWindowEndsAt: '70',
      });
    if (path.endsWith('/preview'))
      return Response.json({
        params: input,
        snapshot: {
          currentAnswer: '0',
          lastResolvedAt: '0',
          lastUnresolvedAt: '0',
          correctionsUsed: 1,
          disputeWindowSeconds: '60',
        },
        confirmation: { fingerprint },
      });
    return Response.json({
      items: [
        {
          questionId: hash,
          market: address,
          title: { en: 'Market question', zh: '市场问题' },
          status: 'awaiting_resolution',
          currentAnswer: '0',
          correctionsUsed: 1,
          disputeWindowEndsAt: null,
          evidenceUri: null,
          outcomes: [
            { answer: '1', name: { en: 'Yes', zh: '是' } },
            { answer: '2', name: { en: 'No', zh: '否' } },
          ],
        },
      ],
    });
  });
  fetch.mockImplementation(
    ((original) => (path, init) =>
      init?.method === 'POST' && path.endsWith('/resolutions')
        ? Promise.resolve(
            Response.json({
              status: 'pending',
              txHash: hash,
              resolvedAt: null,
              disputeWindowEndsAt: null,
            }),
          )
        : original(path, init))(fetch.getMockImplementation()!),
  );
  render(<AdminConsole section="resolutions" />, { wrapper });
  await user.selectOptions(
    await screen.findByLabelText('Winning outcome'),
    '1',
  );
  await user.type(screen.getByLabelText('Evidence link'), evidenceUri);
  await user.click(screen.getByRole('button', { name: 'Preview decision' }));

  const confirmation = await screen.findByRole('alertdialog');
  expect(within(confirmation).getByText('Yes')).toBeVisible();
  expect(within(confirmation).getByText(evidenceUri)).toBeVisible();
  expect(within(confirmation).getByText('60')).toBeVisible();
  expect(
    fetch.mock.calls.filter(
      ([path, init]) =>
        path.endsWith('/resolutions') && init?.method === 'POST',
    ),
  ).toHaveLength(0);

  await user.click(
    within(confirmation).getByRole('button', { name: 'Confirm and submit' }),
  );
  expect(await screen.findByText('Confirmed')).toBeVisible();
  const sent = fetch.mock.calls.find(
    ([path, init]) =>
      path === '/api/admin/resolutions' && init?.method === 'POST',
  );
  expect(JSON.parse(String(sent?.[1]?.body))).toEqual({
    input,
    confirmation: { fingerprint },
  });
  expect(screen.getByText(hash)).toBeVisible();
});

it('终裁表的每一个 Safe 字段可单独复制', async () => {
  const user = userEvent.setup();
  const tx = {
    safe: address,
    to: address,
    value: '0',
    data: '0x1234',
    operation: 1,
    safeTxGas: '0',
    baseGas: '0',
    gasPrice: '0',
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
    nonce: '7',
    safeTxHash: hash,
    questionIds: [hash],
    previousInvalidated: false,
    command: 'safe-exec.sh ...',
  };
  api((path) =>
    path.endsWith('/session')
      ? Response.json({ address })
      : Response.json({ transaction: tx, previousInvalidated: false }),
  );
  render(<AdminConsole section="finalisations" />, { wrapper });
  for (const [field, value] of Object.entries(tx)) {
    if (field === 'previousInvalidated') continue;
    await user.click(
      await screen.findByRole('button', { name: `Copy ${field}` }),
    );
    expect(await navigator.clipboard.readText()).toBe(
      Array.isArray(value) ? JSON.stringify(value) : String(value),
    );
  }
});
