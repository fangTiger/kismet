import { expect, type Locator } from '@playwright/test';
import { Pool } from 'pg';
import { injectWallet } from './injected-wallet';
import { connectWallet, localChain, seedTitle, signAdminSession, test } from './local-runtime';
import { testAccount, testAccountKey } from '../test/anvil-fixture';

const headings = {
  zh: {
    home: '信息市场',
    portfolio: '我的',
    leaderboard: '排行榜',
    admin: '题库',
    risk: '风险提示',
    invite: 'Kismet 邀请',
    resolutions: '判定',
    finalisations: '终裁',
    alerts: '告警',
    adminLogin: '运营登录',
    terms: '用户条款',
    region: '当前地区暂不开放',
    missing: '找不到页面',
  },
  en: {
    home: 'Information markets',
    portfolio: 'My portfolio',
    leaderboard: 'Leaderboard',
    admin: 'Question bank',
    risk: 'Risk disclosure',
    invite: 'Kismet invitation',
    resolutions: 'Resolutions',
    finalisations: 'Finalisations',
    alerts: 'Alerts',
    adminLogin: 'Operator sign-in',
    terms: 'Terms of use',
    region: 'Unavailable in your region',
    missing: 'Page not found',
  },
};

// 截图成交与主流程的真实链上成交使用不同地址，保证历史数据有独立时间线。
const screenshotWallet = testAccount(8);
const historyHashes = ['e1', 'e2'].map((byte) => `0x${byte.repeat(32)}`);
let historyDates: string[];

test.beforeAll(async () => {
  const connectionString = process.env.E2E_DATABASE_URL;
  const market = process.env.E2E_MARKET;
  if (!connectionString || !market) throw new Error('缺少本地成交夹具');
  const { deployment } = localChain();
  const now = Math.floor(Date.now() / 1000);
  const timestamps = [now - 86_400, now - 3_600];
  historyDates = timestamps.map((timestamp) => new Date(timestamp * 1_000).toISOString());
  const pool = new Pool({ connectionString });
  try {
    for (const [index, hash] of historyHashes.entries())
      await pool.query(
        `insert into trade (chain_id, tx_hash, log_index, block_number, block_timestamp,
           transaction_index, market, token_id, "user", side, collateral_amount,
           protocol_fee, integrator_fee, ot_amount)
         values ($1, $2, 0, $3, $4, 0, $5, 2, $6, 'buy', 1000000, 1000, 1000, 1000000000000000000)`,
        [deployment.chainId, hash, index + 1,
          timestamps[index], market.toLowerCase(), screenshotWallet.address.toLowerCase()],
      );
  } finally {
    await pool.end();
  }
});

test.afterAll(async () => {
  const pool = new Pool({ connectionString: process.env.E2E_DATABASE_URL });
  try {
    await pool.query('delete from trade where tx_hash = any($1::text[])', [historyHashes]);
  } finally {
    await pool.end();
  }
});

async function expectSingleLine(times: Locator) {
  await expect(times.first()).toBeVisible();
  for (const time of await times.all()) {
    const { height, lineHeight } = await time.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return {
        height: range.getBoundingClientRect().height,
        lineHeight: Number.parseFloat(getComputedStyle(element).lineHeight),
      };
    });
    expect(height).toBeLessThanOrEqual(lineHeight + 1);
    await expect(time).toHaveCSS('white-space', 'nowrap');
  }
}

for (const locale of ['zh', 'en'] as const) {
  test(`${locale} 受限地区只读页面正常渲染，运营后台可单独放行`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setExtraHTTPHeaders({ 'x-vercel-ip-country': 'US' });
    for (const path of ['leaderboard', 'terms', 'risk'] as const) {
      const response = await page.goto(`/${locale}/${path}`);
      expect(response?.status()).toBe(200);
      expect(await response?.text()).toContain(headings[locale][path]);
      await expect(page.getByRole('heading', { name: headings[locale][path], exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: /连接钱包|Connect wallet/ })).toHaveCount(0);
    }
    const admin = await page.goto(`/${locale}/admin`);
    expect(admin?.status()).toBe(200);
    await expect(page.getByRole('heading', { name: headings[locale].adminLogin })).toBeVisible();
    await signAdminSession(page.request);
    const alerts = await page.goto(`/${locale}/admin/alerts`);
    expect(alerts?.status()).toBe(200);
    await expect(page.getByRole('heading', { name: headings[locale].alerts, exact: true })).toBeVisible();
    for (const path of ['portfolio', `markets/${process.env.E2E_MARKET}`]) {
      expect((await page.goto(`/${locale}/${path}`))?.status()).toBe(200);
      await expect(page.getByRole('heading', { name: headings[locale].region })).toBeVisible();
    }
    expect(errors).toEqual([]);
  });
}

test('移动端长告警可展开，横向滚动时确认按钮仍可点击', async ({ page }) => {
  const connectionString = process.env.E2E_DATABASE_URL;
  if (!connectionString) throw new Error('缺少本地告警夹具数据库');
  const pool = new Pool({ connectionString });
  const subject = 'long-e2e-subject-'.repeat(16);
  try {
    await pool.query(
      "insert into alert (level, type, subject, details) values ('warning', 'e2e-alert', $1, '{}'::jsonb)",
      [subject],
    );
  } finally {
    await pool.end();
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await signAdminSession(page.request);
  expect((await page.goto('/zh/admin/alerts'))?.status()).toBe(200);
  const row = page.getByRole('row').filter({ hasText: 'e2e-alert' });
  const summary = row.getByTitle(subject);
  const action = row.getByRole('button', { name: '确认告警' });
  const table = page.locator('.admin-table-wrap').filter({ has: row });
  await expect(summary).toBeVisible();
  expect(
    await summary.evaluate(
      (element) => element.scrollWidth > element.clientWidth,
    ),
  ).toBe(true);
  const before = await action.boundingBox();
  expect(before).not.toBeNull();
  await table.evaluate((element) => {
    element.scrollLeft = element.scrollWidth;
  });
  const after = await action.boundingBox();
  expect(after?.x).toBeCloseTo(before!.x, 0);
  await table.evaluate((element) => {
    element.scrollLeft = 0;
  });
  await summary.click();
  await expect(row.locator('details[open] small')).toHaveText(subject);
  await action.click();
  await expect(
    row.getByRole('cell', { name: '已确认', exact: true }),
  ).toBeVisible();
});

for (const [device, viewport] of Object.entries({
  mobile360: { width: 360, height: 800 },
  mobile390: { width: 390, height: 844 },
  desktop: { width: 1280, height: 844 },
})) {
  for (const locale of ['zh', 'en'] as const) {
    for (const theme of ['light', 'dark'] as const) {
      test(`${device} ${locale} ${theme} 的 SSR、页面结构和截图`, async ({
        page,
        baseURL,
      }, info) => {
        const market = process.env.E2E_MARKET;
        if (!baseURL || !market) throw new Error('缺少本地页面夹具');
        await page.setViewportSize(viewport);
        await page.emulateMedia({
          colorScheme: theme,
          reducedMotion: 'reduce',
        });
        await page
          .context()
          .addCookies([{ name: 'kismet-theme', value: theme, url: baseURL }]);
        await signAdminSession(page.request);
        const mobile = viewport.width < 560;
        if (mobile) await injectWallet(page, testAccountKey(8));

        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        page.on('console', (entry) => {
          if (entry.type() === 'error')
            errors.push(`${entry.location().url} ${entry.text()}`);
        });
        const label = headings[locale];
        const pages = [
          ['home', '', label.home],
          ['detail', `/markets/${market}`, seedTitle[locale]],
          ['leaderboard', '/leaderboard', label.leaderboard],
          ['admin', '/admin', label.admin],
          ['resolutions', '/admin/resolutions', label.resolutions],
          ['finalisations', '/admin/finalisations', label.finalisations],
          ['alerts', '/admin/alerts', label.alerts],
          ['portfolio', '/portfolio', label.portfolio],
          ['account', '/account', label.portfolio],
          ['invite', '/invite/ABCD1234', label.invite],
          ['terms', '/terms', label.terms],
          ['risk', '/risk', label.risk],
          ['region', '/region-restricted', label.region],
        ] as const;

        for (const [name, path, heading] of pages) {
          await test.step(`${name} 返回 200 并渲染标题`, async () => {
            if (name === 'region') {
              expect(
                (await page.request.get(`/${locale}${path}`)).status(),
              ).toBe(200);
              await page.setExtraHTTPHeaders({ 'x-vercel-ip-country': 'US' });
            }
            const response = await page.goto(
              name === 'region' ? `/${locale}` : `/${locale}${path}`,
            );
            expect(response?.status()).toBe(200);
            expect(await response?.text()).toContain(
              path.startsWith('/admin') ? '<main' : heading,
            );
            await expect(page.locator('html')).toHaveAttribute('lang', locale);
            await expect(page.locator('html')).toHaveAttribute(
              'data-theme',
              theme,
            );
            await expect(
              page.getByRole('heading', { name: heading, exact: true }),
            ).toBeVisible();
            if (name === 'home')
              await expect(
                page.getByRole('link', { name: seedTitle[locale] }),
              ).toBeVisible();
            await expect(page.locator('main')).toBeVisible();
            if (mobile && name === 'detail') {
              const trades = page.locator('.recent-trades a');
              for (const hash of historyHashes)
                await expect(trades.filter({ has: page.locator('time') })
                  .and(page.locator(`[href$="${hash}"]`))).toHaveCount(1);
              await expectSingleLine(trades.locator('time'));
            }
            if (mobile && name === 'portfolio') {
              await connectWallet(page, screenshotWallet.address, locale);
              const times = page.locator('#history time');
              for (const date of historyDates)
                await expect(times.and(page.locator(`[datetime="${date}"]`))).toHaveCount(1);
              await expectSingleLine(times);
              const dates = await times.evaluateAll((nodes) =>
                nodes.map((node) => (node as HTMLTimeElement).dateTime),
              );
              expect(dates).toEqual([...historyDates].reverse());
              const title = page.locator('#history')
                .getByRole('link', { name: seedTitle[locale], exact: true })
                .first();
              await expect(title).toBeVisible();
              const lines = await title.evaluate((element) => {
                const range = document.createRange();
                range.selectNodeContents(element);
                return range.getClientRects().length;
              });
              expect(lines).toBeLessThanOrEqual(2);
            }
            await page.screenshot({
              path: info.outputPath(`${name}.png`),
              fullPage: true,
              animations: 'disabled',
            });
            if (name === 'region') await page.setExtraHTTPHeaders({});
          });
        }

        const missing = await page.request.get(
          `/${locale}/markets/0x0000000000000000000000000000000000000001`,
        );
        expect(missing.status()).toBe(404);
        expect(await missing.text()).toContain(label.missing);
        const restricted = await page.request.get(`/${locale}`, {
          headers: { 'x-vercel-ip-country': 'US' },
        });
        expect(restricted.status()).toBe(200);
        expect(await restricted.text()).toContain(label.region);
        expect(errors).toEqual([]);
      });
    }
  }
}
