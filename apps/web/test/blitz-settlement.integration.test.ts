import { readFile } from 'node:fs/promises';
import {
  blitzDeployment,
  createArcTestnet,
  kismetBlitzAbi,
  type BlitzDeployment,
} from 'kismet-sdk';
import { createTransactionSender } from 'kismet-sdk/server';
import {
  createTestClient,
  createWalletClient,
  erc20Abi,
  http,
  maxUint256,
  parseAbi,
  type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { expect, it, vi } from 'vitest';
import { createArcServerClient } from '../src/server/arc-rpc';
import {
  createSignerAuthorization,
  type BlitzRpc,
} from '../src/server/blitz/chain';
import { createBlitzIndexer } from '../src/server/blitz/indexer';
import { runBlitzSettlement } from '../src/server/blitz/settlement';
import { createSnapshotService } from '../src/server/blitz/snapshots';
import { blitzPositions, blitzRounds } from '../src/server/db/schema';
import { createTestDb } from '../src/server/db/testing';
import { createDbTransactionSenderPersistence } from '../src/server/db/transaction-sender';
import { reconcileBlitz } from '../src/server/monitoring/blitz';
import { createOperationsSender } from '../src/server/operations/sender';
import { startAnvil, testAccount, testAccountKey } from './anvil-fixture';

async function artifact(name: string): Promise<Hex> {
  // 主持人先执行 forge build --offline，夹具直接使用相同编译产物。
  const url = new URL(
    `../../../contracts/out/${name}.sol/${name}.json`,
    import.meta.url,
  );
  const { bytecode } = JSON.parse(await readFile(url, 'utf8'));
  return bytecode.object;
}

const collateralAbi = [
  ...erc20Abi,
  ...parseAbi([
    'constructor(string name, string symbol, uint8 decimals)',
    'function mint(address recipient, uint256 amount)',
  ]),
] as const;

vi.setConfig({ testTimeout: 30_000 });

it('本地链结算首轮与作废第二轮，领取后索引和资金对账一致', async () => {
  const chainId = blitzDeployment.chainId;
  const local = await startAnvil(chainId);
  const database = await createTestDb().catch(async (error: unknown) => {
    await local.stop();
    throw error;
  });
  const { db } = database;
  try {
    const { rpcUrl } = local;
    vi.stubEnv('ARC_RPC_URL', rpcUrl);
    vi.stubEnv('ARC_RPC_FALLBACK_URL', rpcUrl);
    const chain = createArcTestnet({ rpcUrl, env: {} });
    const node = createArcServerClient();
    // 本地链使用 viem 自带的 Multicall3 字节码，Arc 调度使用已部署的地址。
    const rpc: BlitzRpc = {
      ...node,
      multicall: (parameters) =>
        node.multicall({
          ...parameters,
          multicallAddress: undefined,
          deployless: true,
        }),
    };
    const anvil = createTestClient({
      chain,
      mode: 'anvil',
      transport: http(rpcUrl),
    });
    const admin = testAccount(0);
    const hotKey = testAccountKey(1);
    const account = privateKeyToAccount(testAccountKey(2));
    const trader = testAccount(3);
    const wallet = createWalletClient({
      account: admin,
      chain,
      transport: http(rpcUrl),
    });
    const receipt = async (hash: Promise<Hex>) => {
      const mined = await rpc.waitForTransactionReceipt({ hash: await hash });
      expect(mined.status).toBe('success');
      return mined;
    };
    const { contractAddress: usdc } = await receipt(
      wallet.deployContract({
        abi: collateralAbi,
        bytecode: await artifact('MockCollateral'),
        args: ['Mock USDC', 'USDC', 6],
      }),
    );
    if (!usdc) throw new Error('本地 USDC 未部署');
    for (const user of [admin.address, trader.address])
      await receipt(
        wallet.writeContract({
          address: usdc,
          abi: collateralAbi,
          functionName: 'mint',
          args: [user, 10_000_000n],
        }),
      );
    const epoch = (await rpc.getBlock()).timestamp;
    const genesis = ((epoch + 59n) / 60n) * 60n;
    const template = blitzDeployment.config;
    const config = {
      ...template,
      usdc,
      genesis: Number(genesis),
      admin: admin.address,
      protocolTreasury: admin.address,
      integrator: admin.address,
      guardian: testAccount(4).address,
      initialSigner: account.address,
    };
    const created = await receipt(
      wallet.deployContract({
        abi: kismetBlitzAbi,
        bytecode: await artifact('KismetBlitz'),
        args: [
          {
            ...config,
            genesis,
            period: BigInt(config.period),
            timeout: BigInt(config.timeout),
            bettingBuffer: BigInt(config.bettingBuffer),
            settleMinDelay: BigInt(config.settleMinDelay),
            claimDelay: BigInt(config.claimDelay),
          },
        ],
      }),
    );
    const address = created.contractAddress;
    if (!address) throw new Error('本地 Blitz 未部署');
    const contract = { address, abi: kismetBlitzAbi } as const;
    const deployment: BlitzDeployment = {
      chainId,
      addresses: { blitz: address },
      startBlock: Number(created.blockNumber),
      deploymentTx: created.transactionHash,
      config,
    };
    for (const user of [admin, trader])
      await receipt(
        wallet.writeContract({
          address: usdc,
          abi: collateralAbi,
          account: user,
          functionName: 'approve',
          args: [address, maxUint256],
        }),
      );
    async function moveTime(t: bigint) {
      await anvil.setNextBlockTimestamp({ timestamp: t });
      await anvil.mine({ blocks: 1 });
    }
    await moveTime(genesis + 5n);
    await receipt(
      wallet.writeContract({
        ...contract,
        functionName: 'bet',
        args: [0n, 0, 1_000_000n],
      }),
    );
    await receipt(
      wallet.writeContract({
        ...contract,
        account: trader,
        functionName: 'bet',
        args: [0n, 1, 1_000_000n],
      }),
    );
    await moveTime(genesis + 65n);
    await receipt(
      wallet.writeContract({
        ...contract,
        functionName: 'bet',
        args: [1n, 0, 1_000_000n],
      }),
    );

    await moveTime(genesis + 370n);
    const fetcher: typeof fetch = async (input) => {
      const url = new URL(String(input));
      const coinbase = url.hostname === 'api.exchange.coinbase.com';
      const pair = coinbase
        ? url.pathname.split('/')[2]
        : url.searchParams.get('pair');
      const candle =
        Number(url.searchParams.get(coinbase ? 'start' : 'since')) +
        (coinbase ? 0 : 1);
      const price =
        BigInt(candle) === genesis + 60n &&
        (pair === 'BTC-USD' || pair === 'XBTUSD')
          ? 110
          : 100;
      const rows =
        BigInt(candle) === genesis + 120n
          ? []
          : coinbase
            ? [[candle, price, price, price, price, 1]]
            : [[candle, ...Array<string>(6).fill(String(price)), 1]];
      return Response.json(
        coinbase ? rows : { error: [], result: { pair: rows, last: candle } },
      );
    };
    const deadline = Date.now() + 30_000;
    const alerts: string[] = [];
    const report = async ({ type }: { type: string }) => {
      alerts.push(type);
    };
    const persistence = createDbTransactionSenderPersistence(db, chainId);
    const sender = createOperationsSender(
      db,
      chainId,
      {
        ...persistence,
        sender: createTransactionSender({
          ...persistence,
          rpcUrl,
          chainId,
          privateKey: hotKey,
          rpcDeadline: deadline,
        }),
      },
      report,
      deadline,
    );
    const { getOrCreateSnapshot } = createSnapshotService({
      db,
      deployment,
      account,
      authorize: createSignerAuthorization(rpc, deployment),
      now: () => Number(genesis + 370n),
      fetcher,
      deadline,
      report,
    });
    await runBlitzSettlement({
      db,
      rpc,
      deployment,
      sender,
      getOrCreateSnapshot,
      report,
      deadline,
    });
    expect(alerts).toEqual([]);
    expect(
      await rpc.readContract({
        ...contract,
        functionName: 'roundInfo',
        args: [0n],
      }),
    ).toMatchObject({ status: 2, winnerMask: 1 });
    expect(
      await rpc.readContract({
        ...contract,
        functionName: 'roundInfo',
        args: [1n],
      }),
    ).toMatchObject({ status: 3 });
    const [settled] = await rpc.getContractEvents({
      ...contract,
      eventName: 'RoundSettled',
      fromBlock: created.blockNumber,
    });
    const [voided] = await rpc.getContractEvents({
      ...contract,
      eventName: 'RoundVoided',
      fromBlock: created.blockNumber,
    });
    expect(settled?.args.roundId).toBe(0n);
    expect(voided?.args).toMatchObject({ roundId: 1n, reason: 3 });
    await receipt(
      wallet.writeContract({
        ...contract,
        functionName: 'claim',
        args: [[0n, 1n]],
      }),
    );
    const indexer = createBlitzIndexer({ db, rpc, deployment });
    const claimBlock = (await rpc.getBlock()).number;
    expect(await indexer.advance(claimBlock, { deadline })).toBe(claimBlock);
    expect(await db.select().from(blitzRounds)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          roundId: 0n,
          status: 'settled',
          winnerMask: 1,
          total: 2_000_000n,
          fee: 32_000n,
          claimStarted: true,
        }),
        expect.objectContaining({
          roundId: 1n,
          status: 'refundable',
          voidReason: 3,
          fee: 0n,
          claimStarted: true,
        }),
      ]),
    );
    expect(await db.select().from(blitzPositions)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          roundId: 0n,
          user: admin.address.toLowerCase(),
          claimed: true,
          claimedAmount: 1_968_000n,
          isRefund: false,
        }),
        expect.objectContaining({
          roundId: 0n,
          user: trader.address.toLowerCase(),
          claimed: false,
        }),
        expect.objectContaining({
          roundId: 1n,
          user: admin.address.toLowerCase(),
          claimed: true,
          claimedAmount: 1_000_000n,
          isRefund: true,
        }),
      ]),
    );
    expect(
      await reconcileBlitz({ db, rpc, deployment, deadline, report }),
    ).toMatchObject({
      blockNumber: claimBlock,
      balance: 32_000n,
      matches: true,
      indexed: {
        outstanding: 0n,
        unsettledDeposits: 0n,
        feesAccrued: 32_000n,
        protocolFeesWithdrawable: 20_000n,
        integratorFeesWithdrawable: 12_000n,
      },
    });

    const withdrawal = await receipt(
      wallet.writeContract({ ...contract, functionName: 'withdrawFees' }),
    );
    expect(await indexer.advance(withdrawal.blockNumber, { deadline })).toBe(
      withdrawal.blockNumber,
    );
    expect(
      await reconcileBlitz({ db, rpc, deployment, deadline, report }),
    ).toMatchObject({
      blockNumber: withdrawal.blockNumber,
      balance: 0n,
      matches: true,
      indexed: {
        feesAccrued: 0n,
        protocolFeesWithdrawable: 0n,
        integratorFeesWithdrawable: 0n,
      },
    });
    expect(alerts).toEqual([]);
  } finally {
    vi.unstubAllEnvs();
    await Promise.all([database.close(), local.stop()]);
  }
});
