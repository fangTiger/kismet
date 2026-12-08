import { setTimeout as wait } from 'node:timers/promises';
import {
  chromium,
  type Page,
  type Response as BrowserResponse,
} from '@playwright/test';
import {
  arcTransactionFees,
  createArcTestnet,
  getDeploymentFromEnv,
} from 'kismet-sdk';
import {
  createPublicClient,
  encodeFunctionData,
  erc20Abi,
  formatGwei,
  http,
  type Address,
} from 'viem';

type Finding = {
  status: 'passed' | 'failed' | 'pending';
  detail: string;
  fields?: string[];
};
const findings: Record<string, Finding> = {};
const waitMs = Number(process.env.CIRCLE_PROBE_TIMEOUT_MS ?? 600_000);
const apiKey = process.env.CIRCLE_API_KEY;
const appId = process.env.NEXT_PUBLIC_CIRCLE_APP_ID;
const baseURL = process.env.E2E_BASE_URL ?? 'https://localhost:3001';
const entities = [
  'entity',
  'session',
  'initialize',
  'wallet',
  'feeLevel',
  'feeExplicit',
  'transaction',
] as const;

function record(
  test: string,
  status: Finding['status'],
  detail: string,
  fields?: string[],
) {
  findings[test] = { status, detail, ...(fields && { fields }) };
}

async function circle<T>(
  pathname: string,
  token?: string,
  body?: object,
): Promise<T> {
  const response = await fetch(`https://api.circle.com/v1/w3s${pathname}`, {
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      ...(token && { 'X-User-Token': token }),
      ...(body && { 'Content-Type': 'application/json' }),
    },
    ...(body && { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(15_000),
    redirect: 'error',
  });
  const result = (await response.json()) as { data?: T; code?: number };
  if (!response.ok || !result.data)
    throw new Error(
      `Circle HTTP ${response.status}${Number.isSafeInteger(result.code) ? ` / ${result.code}` : ''}`,
    );
  return result.data;
}

function nextResponse(
  page: Page,
  path: string,
  accepts: (response: BrowserResponse) => boolean = () => true,
) {
  return page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === path &&
      response.ok() &&
      accepts(response),
    { timeout: waitMs },
  );
}

async function captureFees(
  token: string,
  wallet: { id: string; address: Address },
) {
  const deployment = getDeploymentFromEnv();
  const tx = {
    walletId: wallet.id,
    contractAddress: deployment.config.collateral,
    callData: encodeFunctionData({
      abi: erc20Abi,
      functionName: 'approve',
      args: [deployment.addresses.router, 1000000n],
    }),
  };
  async function attempt(test: string, gas: () => Promise<object>) {
    try {
      const { challengeId } = await circle<{ challengeId: string }>(
        '/user/transactions/contractExecution',
        token,
        {
          ...tx,
          ...(await gas()),
          idempotencyKey: crypto.randomUUID(),
          refId: crypto.randomUUID(),
        },
      );
      record(
        test,
        challengeId ? 'passed' : 'failed',
        '创建 USDC 授权挑战。上链确认和实付手续费需继续实测。',
      );
    } catch (error) {
      const detail =
        error instanceof Error &&
        /^Circle HTTP \d+(?: \/ \d+)?$/.test(error.message)
          ? error.message
          : 'RPC 估费或请求失败';
      record(test, 'failed', detail);
    }
  }
  await attempt('feeLevel', async () => ({ feeLevel: 'MEDIUM' }));
  const rpc = createPublicClient({
    chain: createArcTestnet(),
    transport: http(),
  });
  const deadline = Date.now() + waitMs;
  while ((await rpc.getBalance({ address: wallet.address })) === 0n) {
    if (Date.now() >= deadline) {
      record(
        'feeExplicit',
        'pending',
        '初始钱包仍未注资，等待测试 USDC 后估算 gas。',
      );
      return;
    }
    await wait(5_000);
  }
  await attempt('feeExplicit', async () => {
    const [block, gas] = await Promise.all([
      rpc.getBlock(),
      rpc.estimateGas({
        account: wallet.address,
        to: tx.contractAddress,
        data: tx.callData,
      }),
    ]);
    if (block.baseFeePerGas == null) throw new Error('缺少基础费用');
    const fees = arcTransactionFees(block.baseFeePerGas);
    return {
      gasLimit: ((gas * 12n + 9n) / 10n).toString(),
      priorityFee: formatGwei(fees.maxPriorityFeePerGas),
      maxFee: formatGwei(fees.maxFeePerGas),
    };
  });
}

async function probe() {
  if (!apiKey || !appId) {
    record(
      'entity',
      'failed',
      '请通过进程环境提供 CIRCLE_API_KEY 和 NEXT_PUBLIC_CIRCLE_APP_ID。',
    );
    return;
  }
  try {
    const actual = await circle<{ appId: string }>('/config/entity');
    record(
      'entity',
      actual.appId === appId ? 'passed' : 'failed',
      '核对 API Key 对应的 App ID。',
    );
    if (actual.appId !== appId) return;
  } catch {
    record('entity', 'failed', 'Circle 配置实体查询失败。');
    return;
  }

  const browser = await chromium.launch({ headless: false });
  try {
    const browserContext = await browser.newContext({
      baseURL,
      ignoreHTTPSErrors: true,
    });
    const page = await browserContext.newPage();
    await page.goto('/en');
    const sessionResponse = nextResponse(page, '/api/circle/session');
    await page
      .locator('header')
      .first()
      .getByRole('button', { name: 'Connect wallet', exact: true })
      .click();
    await page.getByRole('button', { name: /Circle wallet.*PIN/ }).click();
    const session = await sessionResponse;
    const credentials = (await session.json()) as {
      userToken?: string;
      encryptionKey?: string;
      recoveryCode?: string;
    };
    const cookie = (await browserContext.cookies()).find(
      (entry) => entry.name === '__Host-kismet-circle',
    );
    record(
      'session',
      credentials.userToken &&
        credentials.encryptionKey &&
        credentials.recoveryCode &&
        cookie?.httpOnly &&
        cookie.secure &&
        cookie.sameSite === 'Lax'
        ? 'passed'
        : 'failed',
      '新建用户、签发临时 SDK 凭据和浏览器设备会话。',
    );

    process.stderr.write('请在浏览器中保存恢复码、设置测试 PIN 与安全问题。\n');
    const initialized = await nextResponse(
      page,
      '/api/circle/initialize',
      (res) => !res.request().postDataJSON()?.complete,
    );
    const challenge = (await initialized.json()) as { challengeId?: string };
    record(
      'initialize',
      challenge.challengeId ? 'passed' : 'failed',
      '初始化返回 SDK 挑战。',
    );
    if (!challenge.challengeId) return;
    await nextResponse(
      page,
      '/api/circle/initialize',
      (res) => res.request().postDataJSON()?.complete === true,
    );
    const renewed = await page.request.post('/api/circle/session', {
      data: { create: false },
    });
    const { userToken, walletAddress } = (await renewed.json()) as {
      userToken: string;
      walletAddress: string;
    };
    const { wallets } = await circle<{
      wallets: {
        id: string;
        address: Address;
        accountType: string;
        blockchain: string;
      }[];
    }>('/wallets', userToken);
    const wallet = wallets.find(
      (entry) =>
        entry.address.toLowerCase() === walletAddress?.toLowerCase() &&
        entry.accountType === 'EOA' &&
        entry.blockchain === 'ARC-TESTNET',
    );
    record(
      'wallet',
      wallet ? 'passed' : 'failed',
      'PIN 初始化后查询 EOA / ARC-TESTNET 钱包。',
    );
    if (!wallet) return;

    const statuses: string[] = [];
    page.on('response', (response) => {
      if (
        !new URL(response.url()).pathname.startsWith(
          '/api/circle/transactions/',
        ) ||
        !response.ok()
      )
        return;
      void response
        .json()
        .then((data: Record<string, unknown>) => {
          if (
            typeof data.state !== 'string' ||
            !('txHash' in data) ||
            !('errorReason' in data)
          )
            return;
          if (!statuses.includes(data.state)) statuses.push(data.state);
          record(
            'transaction',
            statuses.some(
              (state) => state === 'COMPLETE' || state === 'CONFIRMED',
            )
              ? 'passed'
              : 'pending',
            `观察到交易状态：${statuses.join(' → ')}`,
            ['state', 'txHash', 'errorReason'],
          );
        })
        .catch(() => undefined);
    });

    process.stderr.write(
      '请注资并在浏览器中确认至少一笔授权或买入。验证完可关闭浏览器以输出 JSON。\n',
    );
    await captureFees(userToken, wallet);
    if (process.env.CIRCLE_PROBE_TRANSACTION_ID) {
      const id = process.env.CIRCLE_PROBE_TRANSACTION_ID;
      if (/^[\da-f-]{36}$/i.test(id)) {
        const { transaction } = await circle<{
          transaction: Record<string, unknown>;
        }>(`/transactions/${id}`, userToken);
        record(
          'transaction',
          transaction.walletId === wallet.id &&
            typeof transaction.state === 'string'
            ? 'passed'
            : 'failed',
          '查询指定的本人交易，记录状态字段。',
          ['state', 'txHash', 'errorReason'].filter(
            (name) => name in transaction,
          ),
        );
      }
    } else {
      await page
        .waitForEvent('close', { timeout: waitMs })
        .catch(() => undefined);
    }
  } finally {
    await browser.close();
  }
}

try {
  await probe();
} catch {
  record(
    'probe',
    'failed',
    '浏览器流程未完成或 Circle/RPC 请求失败，请检查浏览器当前步骤。',
  );
} finally {
  for (const test of entities) {
    if (!(test in findings)) record(test, 'pending', '等待主持人实测。');
  }
  console.log(JSON.stringify(findings, null, 2));
  if (Object.values(findings).some(({ status }) => status === 'failed'))
    process.exitCode = 1;
}
