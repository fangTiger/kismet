import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { isAddress } from 'viem';
import { injectWallet } from './injected-wallet';
import { continueAfterTerms } from './terms-consent';

const market = process.env.E2E_MARKET;
const budget = process.env.E2E_BUY_USDC;
const shots = process.env.E2E_SHOT_DIR;

test.skip(
  !process.env.E2E_WALLET_PRIVATE_KEY ||
    !process.env.E2E_RPC_URL ||
    !market ||
    !budget ||
    !shots,
  '此规格由主持人手动配置 Arc 演练参数后运行。',
);

test('Arc 演练钱包买入后卖出 1 OT', async ({ page }) => {
  if (!market || !isAddress(market) || !budget || !shots)
    throw new Error('E2E 市场地址、预算或截图目录无效。');
  await mkdir(shots, { recursive: true });
  const screenshot = (name: string) =>
    page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
  const wallet = await injectWallet(page);

  await test.step('连接注入钱包', async () => {
    await page.goto('/zh');
    const header = page.locator('header').first();
    await header.getByRole('button', { name: '连接钱包' }).click();
    await page.getByRole('button', { name: '外部钱包' }).click();
    await page
      .getByRole('button', { name: 'Kismet E2E' })
      .or(page.getByRole('button', { name: /Browser Wallet|浏览器钱包/ }))
      .first()
      .click();
    await expect(
      header.getByRole('button', { name: new RegExp(wallet.slice(0, 4), 'i') }),
    ).toBeVisible();
    await screenshot('01-wallet');
  });

  await test.step('打开市场', async () => {
    await page.goto(`/zh/markets/${market}`);
    const openTrade = page
      .locator('.mobile-trade-entry')
      .getByRole('button', { name: '交易' });
    if (await openTrade.isVisible()) await openTrade.click();
    await expect(
      page.getByRole('textbox', { name: 'USDC 预算' }),
    ).toBeVisible();
    await screenshot('02-market');
  });

  async function completeTrade(side: 'buy' | 'sell') {
    const approval = page.getByRole('button', {
      name: side === 'buy' ? '授权本笔 USDC 预算' : '授权本笔 OT 数量',
    });
    const submit = page.getByRole('button', {
      name: side === 'buy' ? '确认买入' : '确认卖出',
    });
    const executable = approval
      .and(page.locator(':enabled'))
      .or(submit.and(page.locator(':enabled')));
    await expect(executable).toBeVisible({ timeout: 45_000 });
    if (await approval.isVisible()) {
      await approval.click();
      const approved = page.getByText(/授权成功/);
      await continueAfterTerms(page, approved, 45_000);
      await expect(approved).toBeVisible({ timeout: 45_000 });
      await screenshot(side === 'buy' ? '03-buy-approval' : '06-sell-approval');
    }
    await expect(submit).toBeEnabled({ timeout: 45_000 });
    await submit.click();
    const succeeded = page.getByText('交易成功', { exact: true });
    await continueAfterTerms(page, succeeded);
    await expect(succeeded).toBeVisible({ timeout: 60_000 });
  }

  await test.step('买入并等待确认', async () => {
    await page.getByRole('textbox', { name: 'USDC 预算' }).fill(budget);
    await expect(page.getByText('预计实付', { exact: true })).toBeVisible({
      timeout: 45_000,
    });
    await screenshot('03-buy-quote');
    await completeTrade('buy');
    await screenshot('04-buy-success');
  });

  await test.step('卖出 1 OT 并等待确认', async () => {
    await page.getByRole('button', { name: '卖出', exact: true }).click();
    await page.getByRole('textbox', { name: 'OT 数量' }).fill('1');
    await expect(page.getByText('预计净回款', { exact: true })).toBeVisible({
      timeout: 45_000,
    });
    await screenshot('05-sell-quote');
    await completeTrade('sell');
    await screenshot('07-sell-success');
  });
});
