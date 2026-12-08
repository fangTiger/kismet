// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../messages/en.json';
import { DataProvider } from '../data-provider';
import {
  shouldAutoOpenTutorial,
  TutorialButton,
  TutorialProvider,
} from './tutorial';

// 组件测试不在 Next 路由内，模拟当前处于首页
vi.mock('next/navigation', () => ({ usePathname: () => '/en' }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('首次显示，跳过后刷新不再显示，并支持重开、下一步与 Esc', async () => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValue(
        Response.json({ items: [], nextCursor: null, totalPool: '1000000' }),
      ),
  );
  const mount = () =>
    render(
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
        <DataProvider>
          <TutorialProvider>
            <TutorialButton />
          </TutorialProvider>
        </DataProvider>
      </NextIntlClientProvider>,
    );
  mount();
  expect(
    await screen.findByRole('dialog', { name: 'The prize pool moves' }),
  ).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'Skip tutorial' }));
  cleanup();
  mount();
  expect(screen.queryByRole('dialog')).toBeNull();
  const help = screen.getByRole('button', { name: 'Market tutorial' });
  await userEvent.click(help);
  await userEvent.click(screen.getByRole('button', { name: /Next/ }));
  expect(
    screen.getByRole('dialog', { name: 'Potential return multiple' }),
  ).toBeVisible();
  await userEvent.keyboard('{Escape}');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(help).toHaveFocus();
});

it('只在首页与市场详情页自动弹出教程', () => {
  for (const path of ['/zh', '/en/', '/zh/markets/0xabc', '/en/markets/0xabc/'])
    expect(shouldAutoOpenTutorial(path)).toBe(true);
  for (const path of [
    '/zh/admin',
    '/zh/admin/alerts',
    '/en/terms',
    '/zh/xp',
    '/zh/portfolio',
    '/zh/markets/0xabc/card',
    null,
  ])
    expect(shouldAutoOpenTutorial(path)).toBe(false);
});
