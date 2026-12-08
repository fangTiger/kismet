// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { getDeployment } from 'kismet-sdk';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import messages from '../../../messages/en.json';
import type { MarketDetails } from '../../lib/market-data';
import { DataProvider } from '../data-provider';
import { TradePanel } from './trade-panel';

const mocks = vi.hoisted(() => ({
  connect: vi.fn(),
  buy: vi.fn(),
  sell: vi.fn(),
  approveCollateral: vi.fn(),
  approveOutcome: vi.fn(),
  quote: vi.fn(),
  account: vi.fn(),
  wallet: vi.fn(),
  switchChain: vi.fn(),
}));

vi.mock('wagmi', () => ({
  useAccount: mocks.wallet,
  useConfig: () => ({}),
  useSwitchChain: () => ({
    switchChainAsync: mocks.switchChain,
    isPending: false,
  }),
}));
vi.mock('@rainbow-me/rainbowkit', () => ({
  useConnectModal: () => ({ openConnectModal: mocks.connect }),
}));
vi.mock('../../lib/trade/external', () => ({
  externalTradeExecutor: () => ({
    pendingConfirmation: () => undefined,
    buy: mocks.buy,
    sell: mocks.sell,
    approveCollateral: mocks.approveCollateral,
    approveOutcome: mocks.approveOutcome,
  }),
}));
vi.mock('../../lib/trade/index-receipt', () => ({
  indexTradeReceipt: async () => 51n,
}));
vi.mock('../../lib/trade/chain', () => ({
  readTradeMarket: async () => ({
    tick: 10n ** 16n,
    feeBps: 100n,
    gasPrice: 20n * 10n ** 9n,
    blockNumber: 50n,
    limits: {
      minBuy: 1_000_000n,
      maxBuy: 500_000_000n,
      maxPerMarket: 2_000_000_000n,
    },
  }),
  readTradeQuote: mocks.quote,
  readTradeAccount: mocks.account,
}));

const deployment = getDeployment('drill');
const addresses = {
  ...deployment.addresses,
  collateral: deployment.config.collateral,
};
const market = {
  market: addresses.curve,
  curve: addresses.curve,
  collateral: addresses.collateral,
  questionId: `0x${'0'.repeat(64)}`,
  title: 'Test market',
  imageUri: '',
  category: null,
  status: 'trading',
  timestampStart: '1',
  timestampEnd: '100',
  volume24h: '0',
  volumeTotal: '0',
  totalMarketCap: '0',
  pool: '0',
  outcomes: [
    {
      tokenId: '1',
      name: 'June',
      imageUri: '',
      price: '0',
      supply: '0',
      impliedProbability: '0',
      marketCap: '0',
      potentialMultiple: null,
      change24h: null,
    },
  ],
  resolution: {
    answer: '0',
    evidenceUri: null,
    resolvedAt: null,
    disputeWindowEndsAt: null,
    finalisedAt: null,
  },
} satisfies MarketDetails;

function panel() {
  return render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <DataProvider>
        <TradePanel status="trading" market={market} deployment={addresses} />
      </DataProvider>
    </NextIntlClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.wallet.mockReturnValue({
    address: addresses.controller,
    chainId: 5042002,
    isConnected: true,
  });
  mocks.account.mockResolvedValue({
    balance: 20_000_000n,
    gasBalance: 20n * 10n ** 18n,
    otBalance: 3_005_000_000_000_000_000n,
    cumulative: 0n,
    usdcAllowance: 20_000_000n,
    otAllowance: 0n,
  });
  mocks.quote.mockResolvedValue({
    ot: 10n ** 18n,
    collateral: 999_900n,
    averagePrice: 10n ** 18n,
    priceImpactBps: 10n,
    protocolFee: 1_000n,
    integratorFee: 10_000n,
  });
});

afterEach(cleanup);

it('按预计实付禁用低于最低限额的买入，刷新报价不调用签名', async () => {
  panel();
  await userEvent.type(
    screen.getByRole('textbox', { name: 'USDC budget' }),
    '1',
  );
  expect(await screen.findByText(/Estimated minimum budget/)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Submit buy' })).toBeDisabled();
  expect(mocks.buy).not.toHaveBeenCalled();
  expect(mocks.approveCollateral).not.toHaveBeenCalled();
});

it('按市场剩余额度禁用超限买入', async () => {
  const account = await mocks.account();
  mocks.account.mockResolvedValue({ ...account, cumulative: 1_995_000_000n });
  const quote = await mocks.quote();
  mocks.quote.mockResolvedValue({ ...quote, collateral: 9_999_000n });
  panel();
  await userEvent.type(
    screen.getByRole('textbox', { name: 'USDC budget' }),
    '10',
  );
  expect(
    await screen.findByText(/exceeds the remaining market limit/),
  ).toBeVisible();
  expect(screen.getByRole('button', { name: 'Submit buy' })).toBeDisabled();
  expect(mocks.buy).not.toHaveBeenCalled();
});

it('连接钱包保留草稿，连接本身不请求交易签名', async () => {
  mocks.wallet.mockReturnValue({ isConnected: false });
  const { rerender } = panel();
  await userEvent.type(
    screen.getByRole('textbox', { name: 'USDC budget' }),
    '10',
  );
  await userEvent.click(screen.getByRole('button', { name: 'Connect wallet' }));
  expect(mocks.connect).toHaveBeenCalledOnce();
  mocks.wallet.mockReturnValue({
    address: addresses.controller,
    chainId: 5042002,
    isConnected: true,
  });
  rerender(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <DataProvider>
        <TradePanel status="trading" market={market} deployment={addresses} />
      </DataProvider>
    </NextIntlClientProvider>,
  );
  expect(screen.getByRole('textbox', { name: 'USDC budget' })).toHaveValue(
    '10',
  );
  expect(mocks.approveCollateral).not.toHaveBeenCalled();
  expect(mocks.buy).not.toHaveBeenCalled();
});

it('只授权本笔买入预算，确认授权后等待用户再次点击', async () => {
  const account = await mocks.account();
  const quote = await mocks.quote();
  mocks.account.mockResolvedValue({ ...account, usdcAllowance: 0n });
  mocks.quote.mockResolvedValue({ ...quote, collateral: 9_997_810n });
  mocks.approveCollateral.mockImplementation(async (_request, notify) => {
    const hash = '0x1234';
    mocks.account.mockResolvedValue({ ...account, usdcAllowance: 10_000_000n });
    notify({ phase: 'success', hash });
    return { transactionHash: hash, blockNumber: 50n };
  });
  panel();
  await userEvent.type(
    screen.getByRole('textbox', { name: 'USDC budget' }),
    '10',
  );
  const approve = await screen.findByRole('button', {
    name: 'Approve this USDC budget',
  });
  await waitFor(() => expect(approve).toBeEnabled());
  await userEvent.type(
    screen.getByRole('textbox', { name: 'USDC budget' }),
    '{enter}',
  );
  expect(mocks.approveCollateral).not.toHaveBeenCalled();
  await userEvent.click(approve);
  expect(await screen.findByText(/Approval confirmed/)).toBeVisible();
  expect(mocks.approveCollateral).toHaveBeenCalledOnce();
  expect(mocks.approveCollateral).toHaveBeenCalledWith(
    expect.objectContaining({
      amount: 10_000_000n,
      collateral: addresses.collateral,
    }),
    expect.any(Function),
  );
  expect(mocks.buy).not.toHaveBeenCalled();
});

it('全部卖出在输入框保留 tick 精度', async () => {
  panel();
  await userEvent.click(screen.getByRole('button', { name: 'Sell' }));
  const sellAll = screen.getByRole('button', { name: 'Sell all' });
  await waitFor(() => expect(sellAll).toBeEnabled());
  await userEvent.click(sellAll);
  expect(screen.getByRole('textbox', { name: 'OT quantity' })).toHaveValue(
    '3.00',
  );
  expect(mocks.sell).not.toHaveBeenCalled();
});

it('卖出确认时保留报价区域，并合并显示交易和 Gas 余额', async () => {
  const account = await mocks.account();
  mocks.account.mockResolvedValue({
    ...account,
    otAllowance: account.otBalance,
  });
  mocks.sell.mockImplementation(async (_request, notify) => {
    const hash = '0x1234';
    notify({ phase: 'success', hash });
    return { transactionHash: hash, blockNumber: 51n };
  });
  panel();
  await userEvent.click(screen.getByRole('button', { name: 'Sell' }));
  await userEvent.type(
    screen.getByRole('textbox', { name: 'OT quantity' }),
    '1',
  );
  const button = await screen.findByRole('button', { name: 'Submit sell' });
  await waitFor(() => expect(button).toBeEnabled());
  expect(screen.getByText('Balance $20')).toBeVisible();
  expect(screen.queryByText(/Gas balance/)).toBeNull();
  expect(screen.getByText('Estimated net proceeds')).toBeVisible();
  await userEvent.click(button);
  expect(await screen.findByText('Trade successful')).toBeVisible();
  expect(screen.getByText('Estimated net proceeds')).toBeVisible();
});

it('错误网络显示真实切换按钮，点击后请求切到 Arc 测试网', async () => {
  mocks.wallet.mockReturnValue({
    address: addresses.controller,
    chainId: 1,
    isConnected: true,
  });
  panel();
  expect(screen.queryByRole('button', { name: 'Submit buy' })).toBeNull();
  await userEvent.click(
    screen.getByRole('button', { name: 'Switch to Arc Testnet' }),
  );
  expect(mocks.switchChain).toHaveBeenCalledWith({ chainId: 5042002 });
  expect(mocks.buy).not.toHaveBeenCalled();
});

it('余额为零时显示水龙头与钱包地址复制入口', async () => {
  const account = await mocks.account();
  mocks.account.mockResolvedValue({ ...account, balance: 0n, gasBalance: 0n });
  panel();
  expect(
    await screen.findByRole('link', { name: 'Get Arc test USDC' }),
  ).toHaveAttribute('href', 'https://faucet.circle.com');
  expect(
    screen.getByRole('button', { name: /copy wallet address/i }),
  ).toBeVisible();
  expect(screen.getByRole('button', { name: 'Submit buy' })).toBeDisabled();
});

it('滑点失败显示重新报价提示，刷新时不会自动重提', async () => {
  const quote = await mocks.quote();
  mocks.quote.mockResolvedValue({ ...quote, collateral: 9_999_000n });
  mocks.buy.mockImplementationOnce(async (_request, notify) => {
    notify({ phase: 'failure', issue: 'slippage', hash: '0x1234' });
    throw new Error('RouterSlippage');
  });
  panel();
  await userEvent.type(
    screen.getByRole('textbox', { name: 'USDC budget' }),
    '10',
  );
  const button = screen.getByRole('button', { name: 'Submit buy' });
  await waitFor(() => expect(button).toBeEnabled());
  await userEvent.click(button);
  expect(
    await screen.findByText(
      'The price changed. Refresh the quote and try again.',
    ),
  ).toBeVisible();
  await waitFor(() => expect(mocks.quote.mock.calls.length).toBeGreaterThan(2));
  await waitFor(() => expect(button).toBeEnabled());
  expect(mocks.buy).toHaveBeenCalledOnce();
});

it('不同内容的交易须确认放弃上一笔，取消时不会清除或重提', async () => {
  const quote = await mocks.quote();
  mocks.quote.mockResolvedValue({ ...quote, collateral: 9_999_000n });
  const abandon = vi.fn().mockReturnValue(true);
  const confirm = vi
    .spyOn(window, 'confirm')
    .mockReturnValueOnce(false)
    .mockReturnValueOnce(true);
  mocks.buy
    .mockImplementationOnce(async (_request, notify) => {
      notify({
        phase: 'failure',
        issue: 'sendUnknown',
        recovery: { account: addresses.controller, abandon },
      });
      throw new Error('sendUnknown');
    })
    .mockResolvedValueOnce({ transactionHash: '0x1234', blockNumber: 50n });
  try {
    panel();
    await userEvent.type(
      screen.getByRole('textbox', { name: 'USDC budget' }),
      '10',
    );
    const button = screen.getByRole('button', { name: 'Submit buy' });
    await waitFor(() => expect(button).toBeEnabled());
    await userEvent.click(button);
    const recovery = await screen.findByRole('button', {
      name: 'Abandon the previous transaction and resubmit',
    });
    await waitFor(() => expect(recovery).toBeEnabled());
    await userEvent.click(recovery);
    expect(abandon).not.toHaveBeenCalled();
    expect(mocks.buy).toHaveBeenCalledOnce();
    await userEvent.click(recovery);
    expect(abandon).toHaveBeenCalledOnce();
    await waitFor(() => expect(mocks.buy).toHaveBeenCalledTimes(2));
  } finally {
    confirm.mockRestore();
  }
});
