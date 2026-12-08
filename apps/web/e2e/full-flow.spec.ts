import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { expect } from '@playwright/test';
import { adminEndpoints, type ReadResponse } from 'kismet-api';
import {
  ftControllerV2Abi,
  ftMarketV2Abi,
  kismetAdaptorAbi,
  kismetBadgeAbi,
} from 'kismet-sdk';
import {
  erc20Abi,
  isAddress,
  isHash,
  keccak256,
  stringToHex,
  parseEther,
  parseEventLogs,
  type Hash,
} from 'viem';
import type { z } from 'zod';
import { formatMarketMoney, formatOt, formatUsdc } from '../src/lib/format';
import { testAccountKey } from '../test/anvil-fixture';
import { injectWallet } from './injected-wallet';
import {
  connectWallet,
  json,
  localChain,
  question,
  seedTitle,
  signAdminSession,
  test,
  tick,
} from './local-runtime';

const exec = promisify(execFile);
const terms = 'v1';
const evidence = 'https://example.test/e2e-evidence';
const secondTitle = '后台调度测试市场';

// 页面同时刷新链头、报价和余额，留出正常的 RPC 令牌桶补充时间。
const refillRpc = () => delay(7_000);

test.use({ timezoneId: 'UTC' });

test('从匿名浏览到交易、判定、Safe 终裁、领奖及徽章', async ({ page }) => {
  const market = process.env.E2E_MARKET;
  if (!market || !isAddress(market)) throw new Error('本地演示市场缺失');
  const { rpc, advanceTo, deployment } = localChain();
  let walletErrors = 0;
  const address = await injectWallet(page, undefined, {
    failFirstSend: () => {
      walletErrors++;
    },
  });
  if (process.env.E2E_VERBOSE === '1') {
    page.on('response', async (response) => {
      const path = new URL(response.url()).pathname;
      if (response.status() < 400 || !path.startsWith('/api/')) return;
      const method =
        path === '/api/rpc' ? response.request().postDataJSON()?.method : '';
      console.info(`浏览器 API ${response.status()} ${path} ${method ?? ''}`);
    });
  }
  const api = page.request;
  const readMarket = async () =>
    json<ReadResponse<'marketDetails'>>(
      await api.get(`/api/markets/${market}`),
    );
  const user = `/api/users/${address}`;
  const position = { address: market, abi: ftMarketV2Abi } as const;
  const controller = {
    address: deployment.addresses.controller,
    abi: ftControllerV2Abi,
  } as const;
  const balance = () =>
    rpc.readContract({
      address: deployment.config.collateral,
      abi: erc20Abi,
      functionName: 'balanceOf',
      args: [address],
    });
  const ot = () =>
    rpc.readContract({
      ...position,
      functionName: 'balanceOf',
      args: [address, 1n],
    });
  const chainSupply = () =>
    rpc.readContract({ ...position, functionName: 'totalSupply', args: [1n] });
  const questionData = await readMarket();
  const questionId = questionData.questionId;
  const contractAnswer = () =>
    rpc.readContract({
      ...controller,
      functionName: 'getOutcomeAnswer',
      args: [questionId],
    });
  const detailRow = () =>
    page
      .locator('.outcome-table tbody tr')
      .filter({ has: page.getByRole('button', { name: '是', exact: true }) })
      .locator('.outcome-secondary');

  await test.step('匿名浏览服务端列表和详情，再连接注入钱包', async () => {
    expect((await page.goto('/zh'))?.status()).toBe(200);
    await page.getByRole('button', { name: '跳过教程' }).click();
    const header = page.locator('header').first();
    await expect(
      header.getByRole('button', { name: '连接钱包' }),
    ).toBeVisible();
    await page.getByRole('link', { name: seedTitle.zh }).click();
    await expect(page).toHaveURL(new RegExp(`/zh/markets/${market}$`, 'i'));
    await expect(
      page.getByRole('heading', { level: 1, name: seedTitle.zh }),
    ).toBeVisible();
    await expect(detailRow()).toHaveAttribute(
      'title',
      new RegExp(`供应 ${formatOt(await chainSupply(), 'zh')} OT`),
    );
    await connectWallet(page, address);
  });

  const initialBalance = await balance();
  const initialNonce = await rpc.getTransactionCount({ address });
  let bought = 0n;
  let paid = 0n;
  let net = 0n;
  async function trade(side: 'buy' | 'sell') {
    const buy = side === 'buy';
    const approval = page.getByRole('button', {
      name: buy ? '授权本笔 USDC 预算' : '授权本笔 OT 数量',
    });
    await refillRpc();
    await expect(approval).toBeEnabled({ timeout: 30_000 });
    await approval.click();
    if (buy) {
      const prompt = page.getByRole('dialog', { name: '确认用户条款' });
      await expect(prompt).toBeVisible();
      expect(
        await json(await api.get(`${user}/terms?version=${terms}`)),
      ).toMatchObject({ accepted: false });
      await prompt.getByRole('checkbox').check();
      await prompt.getByRole('button', { name: '签名并继续' }).click();
      await expect(
        page.getByRole('status').getByText('网络暂时不稳定，请重试'),
      ).toBeVisible();
      expect(walletErrors).toBe(1);
      expect(await rpc.getTransactionCount({ address })).toBe(initialNonce);
      expect(
        await json(await api.get(`${user}/terms?version=${terms}`)),
      ).toMatchObject({ accepted: true });
      await refillRpc();
      await expect(approval).toBeEnabled();
      await approval.click();
    }
    await expect(page.getByText(/^授权成功/)).toBeVisible({ timeout: 30_000 });
    const submit = page.getByRole('button', {
      name: buy ? '确认买入' : '确认卖出',
    });
    await refillRpc();
    await expect(submit).toBeEnabled({ timeout: 30_000 });
    await submit.click();
    await expect(page.getByText('交易成功', { exact: true })).toBeVisible({
      timeout: 30_000,
    });
  }

  await test.step('首次签署条款并重试授权，买入后卖出，核对链上及索引数值', async () => {
    await page.getByRole('textbox', { name: 'USDC 预算' }).fill('5');
    await trade('buy');
    bought = await ot();
    const afterBuy = await balance();
    paid = initialBalance - afterBuy;
    expect(bought).toBeGreaterThan(parseEther('100'));
    expect(paid).toBeGreaterThan(0n);
    expect(await rpc.getTransactionCount({ address })).toBe(initialNonce + 2);

    await page.getByRole('button', { name: '卖出', exact: true }).click();
    await page.getByRole('textbox', { name: 'OT 数量' }).fill('100');
    await trade('sell');
    const remaining = bought - parseEther('100');
    expect(await ot()).toBe(remaining);
    net = (await balance()) - afterBuy;
    expect(net).toBeGreaterThan(0n);
    expect(await rpc.getTransactionCount({ address })).toBe(initialNonce + 4);
    await expect
      .poll(async () =>
        (
          await json<ReadResponse<'userTrades'>>(
            await api.get(`${user}/trades`),
          )
        ).items.map((row) => ({
          side: row.side,
          collateral: row.collateralAmount,
          ot: row.otAmount,
        })),
      )
      .toEqual([
        {
          side: 'sell',
          collateral: net.toString(),
          ot: parseEther('100').toString(),
        },
        { side: 'buy', collateral: paid.toString(), ot: bought.toString() },
      ]);
    expect(await json(await api.get(`${user}/holdings`))).toEqual([
      expect.objectContaining({
        market: market.toLowerCase(),
        amount: remaining.toString(),
      }),
    ]);

    const supply = await chainSupply();
    const pool = await rpc.readContract({
      ...position,
      functionName: 'totalMarketCap',
    });
    await expect
      .poll(async () => (await readMarket()).outcomes[0]?.supply)
      .toBe(supply.toString());
    expect((await readMarket()).pool).toBe(pool.toString());
    await expect(detailRow()).toHaveAttribute(
      'title',
      new RegExp(`供应 ${formatOt(supply, 'zh')} OT`),
    );
    await expect(
      page
        .locator('.terminal-metrics')
        .getByText(formatMarketMoney(pool, 'zh'), { exact: true }),
    ).toBeVisible();
  });

  await test.step('通过 HTTPS SIWE 登录并在后台建题，运行真实调度开市', async () => {
    await page.goto('/zh/admin');
    await page.getByRole('button', { name: '用钱包签名登录' }).click();
    await expect(page.getByRole('heading', { name: '题库' })).toBeVisible();
    expect(await json(await api.get('/api/admin/auth/session'))).toMatchObject({
      address: address.toLowerCase(),
    });
    expect(await page.context().cookies()).toContainEqual(
      expect.objectContaining({
        name: '__Host-kismet_admin',
        secure: true,
        httpOnly: true,
        sameSite: 'Strict',
      }),
    );
    await page.getByRole('button', { name: '新建题目' }).click();
    const now = Number((await rpc.getBlock()).timestamp);
    const stamp = (seconds: number) =>
      new Date(seconds * 1_000).toISOString().slice(0, 19);
    const fields = {
      链上标题: 'E2E scheduled question',
      分类: 'e2e',
      中文展示标题: secondTitle,
      英文展示标题: 'E2E scheduled question',
      开盘时间: stamp(now + 180),
      截止时间: stamp(now + 3_600),
      '每个结果的种子 OT 数量': '3000',
      '种子支出上限（USDC）': '20',
      判定依据要求: '以测试夹具提供的资料判定。',
      '结果 1 中文名称': '是',
      '结果 1 英文名称': 'Yes',
      '结果 2 中文名称': '否',
      '结果 2 英文名称': 'No',
    };
    for (const [label, value] of Object.entries(fields)) {
      await page.getByLabel(label, { exact: true }).fill(value);
    }
    await page
      .locator('.admin-editor')
      .getByLabel('状态')
      .selectOption('scheduled');
    const saved = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/api/admin/questions' &&
        response.request().method() === 'POST',
    );
    await page.getByRole('button', { name: '保存题目' }).click();
    const created = await saved;
    expect(created.status(), await created.text()).toBe(201);
    const { id } = (await created.json()) as { id: string };
    await tick(api);
    const opened = await question(api, id);
    expect(opened).toMatchObject({
      status: 'opened',
      market: expect.stringMatching(/^0x[\da-fA-F]{40}$/),
    });
    await page.getByRole('button', { name: '刷新', exact: true }).click();
    await expect(
      page.getByRole('row', { name: new RegExp(secondTitle) }),
    ).toContainText('已开市');
  });

  await test.step('推进至截止，验证预览和二次确认，再执行 Safe 导出', async () => {
    await advanceTo(BigInt(questionData.timestampEnd) + 1n);
    await page.goto('/zh/admin/resolutions');
    const card = page
      .locator('article')
      .filter({ has: page.getByRole('heading', { name: seedTitle.zh }) });
    await expect(card).toContainText('已截止 · 待判定');
    await card.getByLabel('获胜结果').selectOption('1');
    await card.getByLabel('依据链接').fill(evidence);
    await card.getByRole('button', { name: '预览判定' }).click();
    const dialog = page.getByRole('alertdialog', { name: '核对判定信息' });
    await expect(dialog.getByRole('link', { name: evidence })).toBeVisible();
    expect(await contractAnswer()).toBe(0n);
    await dialog.getByRole('button', { name: '确认并提交' }).click();
    await expect(
      page.getByRole('status').getByText('已确认', { exact: true }),
    ).toBeVisible({
      timeout: 30_000,
    });
    expect(await contractAnswer()).toBe(1n);
    await tick(api);
    const resolution = (await readMarket()).resolution;
    expect(resolution).toMatchObject({
      answer: '1',
      evidenceUri: evidence,
      finalisedAt: null,
    });
    expect(await json(await api.get('/api/admin/finalisations'))).toMatchObject(
      { transaction: null },
    );
    await advanceTo(BigInt(resolution.disputeWindowEndsAt!) + 1n);

    await page.goto('/zh/admin/finalisations');
    const { transaction } = await json<
      z.output<typeof adminEndpoints.finalisations.response>
    >(await api.get('/api/admin/finalisations'));
    expect(transaction).toMatchObject({
      questionIds: [questionId],
      safe: deployment.config.highPriv,
      operation: 1,
    });
    if (!transaction) throw new Error('缺少后台 Safe 终裁导出');
    await expect(
      page.getByText(transaction.safeTxHash, { exact: true }),
    ).toBeVisible();
    const root = process.env.E2E_RUNTIME_DIR!;
    const { stdout } = await exec(
      'bash',
      [
        fileURLToPath(
          new URL('../../../contracts/script/safe-exec.sh', import.meta.url),
        ),
        '--rpc-url',
        process.env.E2E_RPC_URL!,
        '--safe',
        transaction.safe,
        '--to',
        transaction.to,
        '--data',
        transaction.data,
        '--operation',
        'delegatecall',
        '--expect-safe-nonce',
        transaction.nonce,
        '--expect-safe-tx-hash',
        transaction.safeTxHash,
        '--owner-key',
        'SAFE_OWNER_1_PRIVATE_KEY',
        '--owner-key',
        'SAFE_OWNER_2_PRIVATE_KEY',
        '--executor-key',
        'SAFE_EXECUTOR_PRIVATE_KEY',
      ],
      {
        cwd: root,
        timeout: 45_000,
        env: {
          NODE_ENV: 'test',
          PATH: process.env.PATH,
          SAFE_EXEC_STATE_DIR: root,
          SAFE_OWNER_1_PRIVATE_KEY: testAccountKey(5),
          SAFE_OWNER_2_PRIVATE_KEY: testAccountKey(8),
          SAFE_EXECUTOR_PRIVATE_KEY: testAccountKey(2),
        },
      },
    );
    const hash = stdout.trim();
    if (!isHash(hash)) throw new Error('Safe 执行未返回有效交易哈希');
    expect((await rpc.getTransactionReceipt({ hash })).status).toBe('success');
    expect(
      await rpc.readContract({
        ...controller,
        functionName: 'isFinalised',
        args: [questionId],
      }),
    ).toBe(true);
    await tick(api);
    expect(await readMarket()).toMatchObject({ status: 'finalised' });
  });

  await test.step('我的页核对持仓、成交与预计奖款，领取后核对到账及徽章归属', async () => {
    await page.goto('/zh/portfolio');
    const held = bought - parseEther('100');
    const holdings = page.getByRole('region', { name: '持仓', exact: true });
    await expect(
      holdings.getByRole('row', { name: new RegExp(seedTitle.zh) }),
    ).toContainText(`${formatOt(held, 'zh')} OT`);
    const history = page.getByRole('region', { name: '成交历史' });
    await expect(history.getByRole('row', { name: /买入/ })).toContainText(
      `${formatUsdc(paid, 'zh')} USDC`,
    );
    await expect(history.getByRole('row', { name: /卖出/ })).toContainText(
      `${formatUsdc(net, 'zh')} USDC`,
    );
    const [claimable] = await json<ReadResponse<'userClaimable'>>(
      await api.get(`${user}/claimable`),
    );
    expect(claimable).toMatchObject({
      market: market.toLowerCase(),
      winningOt: held.toString(),
    });
    const payout = BigInt(claimable!.estimatedPayout);
    expect(payout).toBeGreaterThan(0n);
    const claims = page.getByRole('region', { name: '可领奖' });
    await expect(
      claims.getByText(`预计到账 ${formatUsdc(payout, 'zh')} USDC`),
    ).toBeVisible();
    const before = await balance();
    await claims.getByRole('button', { name: '领奖', exact: true }).click();
    await expect(
      claims.getByText(`已到账 ${formatUsdc(payout, 'zh')} USDC`, {
        exact: false,
      }),
    ).toBeVisible({ timeout: 45_000 });
    expect(await balance()).toBe(before + payout);
    expect(await ot()).toBe(0n);
    await expect
      .poll(async () => json(await api.get(`${user}/claimable`)))
      .toEqual([]);
    expect(await json(await api.get(`${user}/holdings`))).toEqual([]);

    const badge = page.getByRole('region', { name: '早期测试者徽章' });
    expect(await json(await api.get(`${user}/badge`))).toMatchObject({
      eligible: true,
      claimed: false,
    });
    await badge.getByRole('button', { name: '领取徽章', exact: true }).click();
    await expect(
      badge.getByText('已领取早期测试者徽章', { exact: true }),
    ).toBeVisible({ timeout: 45_000 });
    const readBadge = async () =>
      json<ReadResponse<'userBadge'>>(await api.get(`${user}/badge`));
    await expect
      .poll(readBadge)
      .toMatchObject({ claimed: true, txHash: expect.any(String) });
    const hash = (await readBadge()).txHash as Hash;
    const badgeReceipt = await rpc.getTransactionReceipt({ hash });
    const [minted] = parseEventLogs({
      abi: kismetBadgeAbi,
      eventName: 'BadgeClaimed',
      logs: badgeReceipt.logs,
    });
    expect(minted?.args.recipient).toBe(address);
    expect(
      await rpc.readContract({
        address: deployment.addresses.badge,
        abi: kismetBadgeAbi,
        functionName: 'ownerOf',
        args: [minted!.args.tokenId],
      }),
    ).toBe(address);
    const receipts = await badge
      .getByRole('link', { name: '查看链上交易' })
      .evaluateAll((links) => links.map((link) => link.getAttribute('href')));
    expect(receipts.length).toBeGreaterThan(0);
    expect(receipts.every((href) => href?.endsWith(hash))).toBe(true);
  });
});

test('后台导入两道题目并由调度在链上开市', async ({ page }, info) => {
  await page.addInitScript(() =>
    localStorage.setItem('kismet-market-tutorial', '1'),
  );
  const api = page.request;
  await signAdminSession(api);
  expect((await page.goto('/zh/admin'))?.status()).toBe(200);
  await page.getByRole('button', { name: '批量建题', exact: true }).click();
  const { rpc, deployment } = localChain();
  const now = Math.max(
    Number((await rpc.getBlock()).timestamp),
    Math.ceil(Date.now() / 1000),
  );
  const stamp = (seconds: number) => new Date(seconds * 1_000).toISOString();
  const rows = [1, 2].map((index) => ({
    chainTitle: `E2E batch market ${index}`,
    title: { zh: `批量开市题目 ${index}`, en: `E2E batch market ${index}` },
    outcomes: [
      { zh: '是', en: 'Yes' },
      { zh: '否', en: 'No' },
    ],
    category: 'e2e-batch',
    opensAt: stamp(now + 180 + index),
    closesAt: stamp(now + 3600),
    evidenceRequirements: '以本地夹具数据判定。',
    otSeed: parseEther('3000').toString(),
    maxSeedSpend: '20000000',
  }));
  await page.getByLabel('上传题目文件').setInputFiles({
    name: 'test-batch.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(rows)),
  });
  await page.getByLabel('导入状态').selectOption('scheduled');
  await page.getByRole('button', { name: '预检', exact: true }).click();
  const submit = page.getByRole('button', { name: '确认写入整批' });
  await expect(submit).toBeEnabled();
  await submit.scrollIntoViewIfNeeded();
  await page.screenshot({
    path: info.outputPath('batch-preflight.png'),
    animations: 'disabled',
  });
  const saved = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/api/admin/questions/batch' &&
      response.request().method() === 'POST',
  );
  await submit.click();
  const response = await saved;
  expect(response.status(), await response.text()).toBe(201);
  const { items } = adminEndpoints.importQuestions.response.parse(
    await response.json(),
  );
  expect(items.map(({ status }) => status)).toEqual(['scheduled', 'scheduled']);
  await tick(api);

  for (const item of items) {
    const opened = await question(api, item.id);
    expect(opened).toMatchObject({
      status: 'opened',
      market: expect.stringMatching(/^0x[\da-fA-F]{40}$/),
      txHash: expect.stringMatching(/^0x[\da-fA-F]{64}$/),
    });
    expect(
      await rpc.readContract({
        address: deployment.addresses.adaptor,
        abi: kismetAdaptorAbi,
        functionName: 'titleUsed',
        args: [keccak256(stringToHex(item.chainTitle))],
      }),
    ).toBe(true);
  }
});
