import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { injectWallet } from './injected-wallet';

const key = process.env.E2E_ADMIN_PRIVATE_KEY;
const shots = process.env.E2E_SHOT_DIR;

test.skip(
  !key || !process.env.E2E_RPC_URL || !shots,
  '需要已配置白名单的 Arc 演练钱包、RPC 和截图目录。',
);

test('用 SIWE 登录并核对运营后台页面', async ({ page }) => {
  if (!key || !shots) throw new Error('未配置后台演练参数。');
  await mkdir(shots, { recursive: true });
  const screenshot = (name: string) =>
    page.screenshot({
      path: join(shots, `admin-${name}.png`),
      fullPage: true,
    });
  await injectWallet(page, key);
  await page.goto('/zh/admin');
  const header = page.locator('header').first();
  await header.getByRole('button', { name: '连接钱包' }).click();
  await page.getByRole('button', { name: '外部钱包' }).click();
  await page
    .getByRole('button', { name: 'Kismet E2E' })
    .or(page.getByRole('button', { name: /Browser Wallet|浏览器钱包/ }))
    .first()
    .click();
  const questions = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/api/admin/questions' &&
      response.request().method() === 'GET',
  );
  await page.getByRole('button', { name: '用钱包签名登录' }).click();
  expect((await questions).ok()).toBe(true);
  await expect(
    page.getByRole('heading', { name: '题库', exact: true }),
  ).toBeVisible();
  await expect(page.getByText('正在加载…', { exact: true })).toHaveCount(0);
  await screenshot('01-questions');

  for (const section of [
    { label: '判定', endpoints: ['resolutions'], image: '02-resolutions' },
    { label: '终裁', endpoints: ['finalisations'], image: '03-finalisations' },
    {
      label: '告警',
      endpoints: ['alerts', 'solvency'],
      image: '04-alerts-solvency',
    },
  ]) {
    await test.step(`查看${section.label}`, async () => {
      const responses = section.endpoints.map((name) =>
        page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === `/api/admin/${name}` &&
            response.request().method() === 'GET',
        ),
      );
      await page
        .getByRole('link', { name: section.label, exact: true })
        .click();
      for (const response of await Promise.all(responses))
        expect(response.ok()).toBe(true);
      await expect(
        page.getByRole('heading', { name: section.label, exact: true }),
      ).toBeVisible();
      await expect(page.getByText('正在加载…', { exact: true })).toHaveCount(0);
      await screenshot(section.image);
    });
  }

  if (process.env.E2E_ADMIN_WRITE === '1') {
    await test.step('显式授权时保存一条演练草稿', async () => {
      const title = `Kismet admin E2E ${Date.now()}`;
      const stamp = (hours: number) =>
        new Date(Date.now() + hours * 3_600_000)
          .toISOString()
          .replace(/\.\d{3}Z$/, 'Z');
      const response = await page.evaluate(
        async (payload) => {
          const response = await fetch('/api/admin/questions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          });
          return response.status;
        },
        {
          chainTitle: title,
          title: { zh: title, en: title },
          category: 'e2e',
          outcomes: [
            { zh: '是', en: 'Yes' },
            { zh: '否', en: 'No' },
          ],
          opensAt: stamp(4),
          closesAt: stamp(5),
          otSeed: '1000000000000000000',
          maxSeedSpend: '1000000',
          evidenceRequirements: '本地演练草稿。',
          status: 'draft',
        },
      );
      expect(response).toBe(201);
    });
  }
});
