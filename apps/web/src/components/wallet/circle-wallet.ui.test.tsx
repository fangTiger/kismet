// @vitest-environment jsdom
import type { ConnectButton } from '@rainbow-me/rainbowkit';
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import type { ComponentProps } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../messages/en.json';
import { DataProvider } from '../data-provider';
import { CircleWalletProvider, useCircleWallet } from './circle-wallet';
import { WalletButton } from './wallet-button';

const mocks = vi.hoisted(() => ({ external: vi.fn(), execute: vi.fn() }));
vi.mock('@rainbow-me/rainbowkit', () => ({
  useConnectModal: () => ({ openConnectModal: mocks.external }),
  ConnectButton: {
    Custom: ({ children }: ComponentProps<typeof ConnectButton.Custom>) =>
      children({
        mounted: true,
        openAccountModal: vi.fn(),
        openChainModal: vi.fn(),
        openConnectModal: mocks.external,
        accountModalOpen: false,
        chainModalOpen: false,
        connectModalOpen: false,
      }),
  },
}));
vi.mock('@circle-fin/w3s-pw-web-sdk', () => ({
  QuestionType: { TEXT: 'TEXT' },
  W3SSdk: class {
    execute = mocks.execute;
    setLocalizations() {}
    setCustomSecurityQuestions() {}
    setAuthentication() {}
  },
}));

const address = '0x0000000000000000000000000000000000000031';
const code = 'AAAAA-BBBBB-CCCCC-DDDDD-EEEEEE';

function Entry() {
  const wallet = useCircleWallet();
  return (
    <button onClick={wallet?.openLogin}>{wallet?.address ?? 'Buy'}</button>
  );
}

function renderWallet() {
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <DataProvider>
        <CircleWalletProvider appId="fixture" restore={false}>
          <Entry />
        </CircleWalletProvider>
      </DataProvider>
    </NextIntlClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('未连接钱包时提供短文案，同时保留完整的可访问名称', () => {
  render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <WalletButton />
    </NextIntlClientProvider>,
  );

  const button = screen.getByRole('button', { name: 'Connect wallet' });
  expect(button).toContainElement(screen.getByText('Connect wallet'));
  expect(button).toContainElement(screen.getByText('Connect'));
});

it('only opens the external connector after the user selects it', async () => {
  renderWallet();
  expect(screen.queryByRole('dialog')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Buy' }));
  expect(
    screen.getByRole('button', { name: /Circle wallet.*PIN/ }),
  ).toBeVisible();
  expect(mocks.external).not.toHaveBeenCalled();
  await userEvent.click(
    screen.getByRole('button', { name: 'External wallet' }),
  );
  expect(mocks.external).toHaveBeenCalledOnce();
});

it('requires saving the single-use display before initializing PIN', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path, init) => {
      if (path === '/api/circle/session')
        return Response.json({
          userToken: 'token',
          encryptionKey: 'key',
          binding: 'fixture',
          expiresAt: Date.now() + 3600000,
          walletAddress: null,
          recoveryCode: code,
        });
      if (path === '/api/circle/initialize') {
        return Response.json(
          JSON.parse(init.body).complete
            ? { walletAddress: address }
            : { challengeId: 'setup' },
        );
      }
      return Response.json({ error: 'unavailable' }, { status: 503 });
    }),
  );
  mocks.execute.mockImplementation((_, callback) =>
    callback(undefined, { status: 'COMPLETE' }),
  );
  renderWallet();
  await userEvent.click(screen.getByRole('button', { name: 'Buy' }));
  await userEvent.click(
    screen.getByRole('button', { name: /Circle wallet.*PIN/ }),
  );
  expect(await screen.findByText(code)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Set up PIN' })).toBeDisabled();
  expect(mocks.execute).not.toHaveBeenCalled();
  await userEvent.click(
    screen.getByRole('checkbox', { name: 'I saved my recovery code' }),
  );
  await userEvent.click(screen.getByRole('button', { name: 'Set up PIN' }));
  expect(await screen.findByRole('button', { name: address })).toBeVisible();
  expect(screen.queryByText(code)).toBeNull();
  expect(mocks.execute).toHaveBeenCalledOnce();
});

it('SDK iframe 的取消事件释放初始化确认按钮', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path) =>
      path === '/api/circle/session'
        ? Response.json({
            userToken: 'token',
            encryptionKey: 'key',
            binding: 'fixture',
            expiresAt: Date.now() + 3600000,
            walletAddress: null,
            recoveryCode: code,
          })
        : Response.json({ challengeId: 'setup' }),
    ),
  );
  mocks.execute.mockImplementation(() => {
    const iframe = document.createElement('iframe');
    iframe.id = 'sdkIframe';
    document.body.append(iframe);
    const source = iframe.contentWindow!;
    queueMicrotask(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          origin: 'https://pw-auth.circle.com',
          source,
          data: { onClose: true },
        }),
      );
      iframe.remove();
    });
  });
  renderWallet();
  await userEvent.click(screen.getByRole('button', { name: 'Buy' }));
  await userEvent.click(
    screen.getByRole('button', { name: /Circle wallet.*PIN/ }),
  );
  await userEvent.click(
    await screen.findByRole('checkbox', { name: 'I saved my recovery code' }),
  );
  await userEvent.click(screen.getByRole('button', { name: 'Set up PIN' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Circle confirmation was canceled.',
  );
  expect(screen.getByRole('button', { name: 'Set up PIN' })).toBeEnabled();
});
