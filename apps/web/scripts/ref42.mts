// 临时：滚动首页并进入市场详情
import { chromium } from '@playwright/test';
const out = process.argv[2];
const b = await chromium.launch();
for (const v of [{ n: 'd', w: 1440, h: 900, mobile: false }, { n: 'm', w: 390, h: 844, mobile: true }]) {
  const c = await b.newContext({ viewport: { width: v.w, height: v.h }, isMobile: v.mobile, hasTouch: v.mobile });
  const p = await c.newPage();
  await p.goto('https://www.42.space/', { waitUntil: 'networkidle', timeout: 90000 }).catch(() => {});
  await p.waitForTimeout(4000);
  const skip = p.getByText('Skip tutorial', { exact: true }).first();
  if (await skip.isVisible().catch(() => false)) { await skip.click(); await p.waitForTimeout(1000); }
  await p.mouse.move(v.w / 2, v.h / 2);
  for (let i = 1; i <= 3; i++) { await p.mouse.wheel(0, v.h * 0.85); await p.waitForTimeout(1500); await p.screenshot({ path: `${out}/${v.n}-scroll${i}.png` }); }
  const card = p.getByText(/Game of the Year|Chain of Command|Crypto race/).first();
  if (await card.isVisible().catch(() => false)) {
    await card.click(); await p.waitForTimeout(6000);
    console.log(v.n, '详情 URL', p.url());
    await p.screenshot({ path: `${out}/${v.n}-market.png` });
    await p.mouse.wheel(0, v.h * 0.85); await p.waitForTimeout(1500);
    await p.screenshot({ path: `${out}/${v.n}-market2.png` });
  } else console.log(v.n, '未找到市场卡片');
  await c.close();
}
await b.close();
