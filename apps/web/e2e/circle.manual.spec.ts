import { expect, test, type Page } from '@playwright/test';

async function trySetupPin(page: Page, pin: string) {
  const frame = page.frameLocator('#sdkIframe');
  const next = frame.getByRole('button', {
    name: /^(continue|confirm|next)$/i,
  });
  for (let step = 0; step < 2; step++) {
    const digits = frame.locator('input[maxlength="1"]:visible');
    const password = frame.locator('input[type="password"]:visible');
    if (
      (await digits.first().isVisible()) &&
      (await digits.count()) === pin.length
    ) {
      await digits.first().focus();
      await page.keyboard.type(pin);
    } else if ((await password.count()) === 1) {
      await password.fill(pin);
    } else {
      return false;
    }
    if ((await next.count()) === 1 && (await next.isEnabled()))
      await next.click();
    else return false;
  }

  // 仅在 iframe 暴露原生表单时自动选择问题与填写测试答案。
  const questions = frame.locator('select:visible');
  if ((await questions.count()) !== 2) return false;
  for (let index = 0; index < 2; index++)
    await questions.nth(index).selectOption({ index: index + 1 });
  const answers = frame.getByRole('textbox', { name: /^answer$/i });
  if ((await answers.count()) !== 2) return false;
  await answers.nth(0).fill('local test answer alpha');
  await answers.nth(1).fill('local test answer beta');
  if ((await next.count()) === 1 && (await next.isEnabled()))
    await next.click();
  const finish = frame.getByRole('button', {
    name: /^(confirm|done|finish)$/i,
  });
  if ((await finish.count()) === 1 && (await finish.isEnabled()))
    await finish.click();
  return true;
}

test('Circle PIN 初始化与钱包截图', async ({ page }, info) => {
  test.skip(
    process.env.E2E_CIRCLE_MANUAL !== '1',
    '需要主持人连接真实 Circle、浏览器与测试账户',
  );
  test.setTimeout(600_000);
  await page.goto('/en');
  const header = page.locator('header').first();
  await header
    .getByRole('button', { name: 'Connect wallet', exact: true })
    .click();
  await page.getByRole('button', { name: /Circle wallet.*PIN/ }).click();
  await expect(page.getByText('I saved my recovery code')).toBeVisible();
  // 主持人先保存仅展示一次的恢复码，再在检查器点击继续。
  await page.pause();
  await page
    .getByRole('checkbox', { name: 'I saved my recovery code' })
    .check();
  const walletReady = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/api/circle/initialize' &&
      response.ok() &&
      response.request().postDataJSON()?.complete === true,
    { timeout: 480_000 },
  );
  await page.getByRole('button', { name: 'Set up PIN' }).click();
  await expect(page.locator('#sdkIframe')).toBeVisible({ timeout: 30_000 });
  const pin = process.env.E2E_CIRCLE_PIN;
  if (
    !pin ||
    !/^\d{6}$/.test(pin) ||
    !(await trySetupPin(page, pin).catch(() => false))
  )
    await page.pause();
  else if (
    !(await page
      .locator('#sdkIframe')
      .waitFor({ state: 'hidden', timeout: 5_000 })
      .then(
        () => true,
        () => false,
      ))
  )
    await page.pause();
  const ready = await walletReady;
  const { walletAddress } = (await ready.json()) as { walletAddress: string };
  await header
    .getByRole('button', { name: new RegExp(walletAddress.slice(0, 6), 'i') })
    .click();
  await expect(page.getByText(walletAddress, { exact: true })).toBeVisible();
  // 只在 SDK 关闭且恢复码离开界面后截图。
  await page.screenshot({
    path: info.outputPath('circle-wallet.png'),
    fullPage: true,
  });
});
