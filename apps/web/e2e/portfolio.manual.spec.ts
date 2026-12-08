import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { injectWallet } from './injected-wallet';
import { continueAfterTerms } from './terms-consent';

const shots = process.env.E2E_SHOT_DIR;

test.skip(
  !process.env.E2E_WALLET_PRIVATE_KEY || !process.env.E2E_RPC_URL || !shots,
  '此规格由主持人手动配置 Arc 演练钱包、RPC 与截图目录后运行。',
);

test('Arc 演练钱包查看资产、按资格领取并查看排行榜', async ({ page }) => {
  if (!shots) throw new Error('需要配置截图目录。');
  await mkdir(shots, { recursive: true });
  const screenshot = (name: string) =>
    page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
  const wallet = await injectWallet(page);

  await test.step('连接钱包并查看我的页面', async () => {
    await page.goto('/zh/portfolio');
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
    await expect(
      page
        .getByRole('region', { name: '测试网 XP' })
        .getByText('预估（未结算）'),
    ).toBeVisible({ timeout: 45_000 });
    await screenshot('portfolio-01-overview');
  });

  await test.step('如果有可领奖的市场，完成逐项授权和领奖', async () => {
    const region = page.getByRole('region', { name: '可领奖' });
    const claim = region
      .getByRole('button', { name: '领奖', exact: true })
      .first();
    await expect(
      claim.or(region.getByText('当前没有可领奖的市场。')),
    ).toBeVisible({ timeout: 45_000 });
    if (await claim.isVisible()) {
      await claim.click();
      const received = region.getByText(/已到账 .* USDC/).first();
      await continueAfterTerms(page, received, 90_000);
      await expect(received).toBeVisible({ timeout: 90_000 });
      await screenshot('portfolio-02-payout');
    }
  });

  await test.step('如果有资格，领取早期测试者徽章', async () => {
    const region = page.getByRole('region', { name: '早期测试者徽章' });
    const claim = region.getByRole('button', { name: '领取徽章', exact: true });
    const claimed = region.getByText('已领取早期测试者徽章', { exact: true });
    await expect(
      claim.or(claimed).or(region.getByText('此钱包暂未达到徽章领取条件。')),
    ).toBeVisible({ timeout: 45_000 });
    if (await claim.isVisible()) {
      await claim.click();
      await continueAfterTerms(page, claimed);
      await expect(claimed).toBeVisible({ timeout: 60_000 });
      await screenshot('portfolio-03-badge');
    }
  });

  await test.step('查看排行榜', async () => {
    await page
      .getByRole('navigation', { name: '主导航' })
      .getByRole('link', { name: '排行榜' })
      .first()
      .or(
        page
          .getByRole('navigation', { name: '移动端导航' })
          .getByRole('link', { name: '排行榜' })
          .first(),
      )
      .filter({ visible: true })
      .click();
    await expect(
      page.getByRole('heading', { name: '排行榜', exact: true }),
    ).toBeVisible();
    await expect(page.getByText(/周起始日.*预估（未结算）/)).toBeVisible({
      timeout: 45_000,
    });
    await screenshot('portfolio-04-leaderboard');
  });
});
