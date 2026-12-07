import { expect, type Locator, type Page } from '@playwright/test';

export async function continueAfterTerms(
  page: Page,
  completed: Locator,
  timeout = 60_000,
) {
  const prompt = page.getByRole('dialog', { name: '确认用户条款' });
  await expect(prompt.or(completed).first()).toBeVisible({ timeout });
  if (await prompt.isVisible()) {
    await prompt.getByRole('checkbox').check();
    await prompt.getByRole('button', { name: '签名并继续' }).click();
  }
}
