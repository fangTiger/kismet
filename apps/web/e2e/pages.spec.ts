import { expect } from '@playwright/test';
import { Pool } from 'pg';
import { seedTitle, signAdminSession, test } from './local-runtime';

const headings = {
  zh: {
    home: '信息市场',
    portfolio: '我的',
    leaderboard: '排行榜',
    admin: '题库',
    terms: '用户条款',
    region: '当前地区暂不开放',
    missing: '找不到页面',
  },
  en: {
    home: 'Information markets',
    portfolio: 'My portfolio',
    leaderboard: 'Leaderboard',
    admin: 'Question bank',
    terms: 'Terms of use',
    region: 'Unavailable in your region',
    missing: 'Page not found',
  },
};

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
  mobile: { width: 390, height: 844 },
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
          ['portfolio', '/portfolio', label.portfolio],
          ['leaderboard', '/leaderboard', label.leaderboard],
          ['admin', '/admin', label.admin],
          ['terms', '/terms', label.terms],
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
              name === 'admin' ? '<main' : heading,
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
