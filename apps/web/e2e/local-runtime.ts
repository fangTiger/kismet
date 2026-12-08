import {
  expect,
  test as base,
  type APIRequestContext,
  type APIResponse,
  type Page,
} from '@playwright/test';
import { createArcTestnet, getDeploymentFromEnv } from 'kismet-sdk';
import { createPublicClient, createTestClient, http } from 'viem';
import { adminEndpoints } from 'kismet-api';
import type { z } from 'zod';
import { testAccount } from '../test/anvil-fixture';

export const test = base.extend({
  baseURL: async ({}, use) => {
    await use(process.env.E2E_BASE_URL);
  },
});

export const seedTitle = {
  zh: '本地端到端教学市场',
  en: 'Local end-to-end market',
};

export const screenshotTitle = {
  zh: 'Arc 日均达 10 万？',
  en: 'Arc volume target?',
};

export async function json<T>(response: APIResponse, status = 200): Promise<T> {
  expect(response.status(), `${response.url()} ${await response.text()}`).toBe(
    status,
  );
  return response.json() as Promise<T>;
}

export async function tick(api: APIRequestContext) {
  const response = await api.get('/api/cron/tick', {
    headers: { Authorization: `Bearer ${process.env.E2E_CRON_SECRET}` },
    timeout: 60_000,
  });
  expect(await json(response)).toMatchObject({ status: 'success' });
}

export async function signAdminSession(api: APIRequestContext) {
  const account = testAccount(7);
  const { message } = await json<{ message: string }>(
    await api.post('/api/admin/auth/nonce', {
      data: { address: account.address },
    }),
  );
  await json(
    await api.post('/api/admin/auth/login', {
      data: { message, signature: await account.signMessage({ message }) },
    }),
  );
}

export function localChain() {
  const rpcUrl = process.env.E2E_RPC_URL;
  const chain = createArcTestnet({ rpcUrl, env: {} });
  const transport = http(rpcUrl, { retryCount: 0 });
  const rpc = createPublicClient({ chain, transport, cacheTime: 0 });
  const anvil = createTestClient({ chain, transport, mode: 'anvil' });
  const deployment = getDeploymentFromEnv({
    KISMET_DEPLOYMENT: 'local',
    ARC_RPC_URL: rpcUrl,
    KISMET_LOCAL_DEPLOYMENT: process.env.E2E_LOCAL_DEPLOYMENT,
  });
  async function advanceTo(timestamp: bigint) {
    const latest = (await rpc.getBlock()).timestamp;
    if (timestamp > latest) {
      await anvil.increaseTime({ seconds: Number(timestamp - latest) });
      await anvil.mine({ blocks: 1 });
    }
    expect((await rpc.getBlock()).timestamp).toBeGreaterThanOrEqual(timestamp);
  }
  return { rpc, anvil, deployment, advanceTo };
}

export async function question(api: APIRequestContext, id: string) {
  return json<z.output<typeof adminEndpoints.question.response>>(
    await api.get(`/api/admin/questions/${id}`),
  );
}

export async function connectWallet(
  page: Page,
  address: string,
  locale: 'zh' | 'en' = 'zh',
) {
  const header = page.locator('header').first();
  const button = header.getByRole('button', {
    name: locale === 'zh' ? '连接钱包' : 'Connect wallet',
  });
  await button.click();
  await page
    .getByRole('button', {
      name: locale === 'zh' ? '外部钱包' : 'External wallet',
    })
    .click();
  await page
    .getByRole('button', { name: 'Kismet E2E' })
    .or(page.getByRole('button', { name: /Browser Wallet|浏览器钱包/ }))
    .first()
    .click();
  await expect(
    header.getByRole('button', { name: new RegExp(address.slice(0, 4), 'i') }),
  ).toBeVisible();
}
