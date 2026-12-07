import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { setTimeout as pause } from 'node:timers/promises';
import {
  createPublicClient,
  createTestClient,
  http,
  keccak256,
  parseGwei,
  parseTransaction,
  toHex,
  type Hash,
  type Hex,
} from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import { foundry } from 'viem/chains';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  inject,
  it,
  vi,
} from 'vitest';
import {
  createTransactionSender,
  type PendingTransaction,
  type TransactionSenderOptions,
  type TransactionSenderStore,
} from '../src/server.js';

type RpcRequest = { id: number; method: string; params: unknown[] };
type Fault = 'method' | 'rate' | 'disconnect' | 'delay' | 'fee';

function shuffledFaults(seed: number): Fault[] {
  const faults: Fault[] = ['method', 'rate', 'disconnect', 'delay'];
  for (let i = faults.length - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const index = seed % (i + 1);
    [faults[i], faults[index]] = [faults[index], faults[i]];
  }
  return faults;
}

const upstream = inject('anvilRpcUrl');
const chain = createPublicClient({
  chain: foundry,
  transport: http(upstream, { retryCount: 0 }),
});
const anvil = createTestClient({
  mode: 'anvil',
  chain: foundry,
  transport: http(upstream),
});
const mnemonic = 'test test test test test test test test test test test junk';
const account = mnemonicToAccount(mnemonic, { addressIndex: 8 });
const recipient = mnemonicToAccount(mnemonic, { addressIndex: 9 }).address;
const privateKey = toHex(account.getHdKey().privateKey!);

describe('服务端交易发送器（anvil）', () => {
  let snapshot: Hex;
  let initialBlock: bigint;
  let initialBaseFee: bigint;
  let baseFeeChanged: boolean;
  let initialNonce: number;
  let rpcUrl: string;
  let faults: Fault[];
  let disconnectAfterForward: boolean;
  let beforeBroadcast: (raw: Hex) => Promise<void>;
  let readFailures: number;
  let staleLatestReads: number;
  let hideReceipts: boolean;
  let rawRequests: Hex[];
  let nonceTags: unknown[];
  let records: Map<string, PendingTransaction>;
  let storedHashes: Hash[];
  let store: TransactionSenderStore;
  let lockTail: Promise<void>;

  async function proxy(request: IncomingMessage, response: ServerResponse) {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');
    const rpc: RpcRequest = JSON.parse(body);
    if (request.url === '/unavailable') {
      response.writeHead(429).end('Too Many Requests');
      return;
    }
    if (hideReceipts && rpc.method === 'eth_getTransactionReceipt') {
      response.setHeader('Content-Type', 'application/json');
      response.end(
        JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: null }),
      );
      return;
    }
    if (readFailures > 0 && rpc.method === 'eth_chainId') {
      readFailures--;
      response.writeHead(429).end('Too Many Requests');
      return;
    }
    if (
      staleLatestReads > 0 &&
      rpc.method === 'eth_getTransactionCount' &&
      rpc.params[1] === 'latest'
    ) {
      staleLatestReads--;
      response.setHeader('Content-Type', 'application/json');
      response.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: rpc.id,
          result: toHex(initialNonce),
        }),
      );
      return;
    }
    if (rpc.method === 'eth_getTransactionCount') nonceTags.push(rpc.params[1]);
    const isBroadcast = rpc.method === 'eth_sendRawTransaction';
    if (isBroadcast) {
      const raw = rpc.params[0] as Hex;
      rawRequests.push(raw);
      await beforeBroadcast(raw);
      switch (faults.shift()) {
        case 'method':
          response.setHeader('Content-Type', 'application/json');
          response.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: rpc.id,
              error: { code: -32601, message: '临时不可用' },
            }),
          );
          return;
        case 'rate':
          response.writeHead(429).end('Too Many Requests');
          return;
        case 'fee':
          response.setHeader('Content-Type', 'application/json');
          response.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: rpc.id,
              error: {
                code: -32000,
                message: 'maxFeePerGas less than block base fee',
              },
            }),
          );
          return;
        case 'disconnect':
          response.destroy();
          return;
        case 'delay':
          await pause(500, undefined, { ref: false });
          response.destroy();
          return;
      }
    }
    const result = await fetch(upstream, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    const reply = await result.text();
    if (isBroadcast && disconnectAfterForward) {
      disconnectAfterForward = false;
      response.destroy();
      return;
    }
    response
      .writeHead(result.status, { 'Content-Type': 'application/json' })
      .end(reply);
  }

  const proxyServer = createServer((request, response) => {
    void proxy(request, response).catch((error: unknown) => {
      response.writeHead(502).end(String(error));
    });
  });

  beforeAll(async () => {
    await new Promise<void>((resolve, reject) => {
      proxyServer.once('error', reject);
      proxyServer.listen(0, '127.0.0.1', resolve);
    });
    const address = proxyServer.address();
    if (address === null || typeof address === 'string')
      throw new Error('无法取得测试代理端口');
    rpcUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    if (!proxyServer.listening) return;
    await new Promise<void>((resolve, reject) => {
      proxyServer.close((error) => (error ? reject(error) : resolve()));
      proxyServer.closeAllConnections();
    });
  });

  beforeEach(async () => {
    snapshot = await anvil.snapshot();
    const latestBlock = await chain.getBlock({ blockTag: 'latest' });
    initialBlock = latestBlock.number;
    initialBaseFee = latestBlock.baseFeePerGas!;
    baseFeeChanged = false;
    initialNonce = await chain.getTransactionCount({
      address: account.address,
      blockTag: 'latest',
    });
    faults = [];
    disconnectAfterForward = false;
    beforeBroadcast = async () => {};
    readFailures = 0;
    staleLatestReads = 0;
    hideReceipts = false;
    rawRequests = [];
    nonceTags = [];
    records = new Map();
    storedHashes = [];
    lockTail = Promise.resolve();

    async function save(record: PendingTransaction) {
      records.set(record.businessKey, structuredClone(record));
      storedHashes.push(...record.attempts.map(({ hash }) => hash));
    }

    store = {
      async findByBusinessKey(key) {
        return records.get(key);
      },
      async findByNonce(from, nonce) {
        return [...records.values()].find(
          (value) => value.from === from && value.nonce === nonce,
        );
      },
      async insert(record) {
        if (
          records.has(record.businessKey) ||
          (await store.findByNonce(record.from, record.nonce))
        ) {
          throw new Error('测试存储拒绝重复交易');
        }
        await save(record);
      },
      update: save,
    };
  });

  afterEach(async () => {
    await anvil.setAutomine(true);
    await anvil.revert({ id: snapshot });
    if (baseFeeChanged)
      await anvil.setNextBlockBaseFeePerGas({ baseFeePerGas: initialBaseFee });
  });

  function createSender(overrides: Partial<TransactionSenderOptions> = {}) {
    return createTransactionSender({
      rpcUrl,
      rpcTimeoutMs: 250,
      chainId: foundry.id,
      privateKey,
      store,
      maxRetries: 5,
      retryDelayMs: 5,
      lock: {
        async withLock(from, task) {
          expect(from).toBe(account.address);
          const previous = lockTail;
          let release!: () => void;
          lockTail = new Promise<void>((resolve) => {
            release = resolve;
          });
          await previous;
          try {
            return await task();
          } finally {
            release();
          }
        },
      },
      ...overrides,
    });
  }

  const transfer = { to: recipient, value: 1n };

  async function assertMined(expected: Hash[]) {
    const actual: { hash: Hash; nonce: number }[] = [];
    const last = await chain.getBlockNumber({ cacheTime: 0 });
    for (
      let blockNumber = initialBlock + 1n;
      blockNumber <= last;
      blockNumber++
    ) {
      const block = await chain.getBlock({
        blockNumber,
        includeTransactions: true,
      });
      for (const { from, hash, nonce } of block.transactions) {
        if (from.toLowerCase() === account.address.toLowerCase())
          actual.push({ hash, nonce });
      }
    }
    expect(actual).toEqual(
      expected.map((hash, index) => ({ hash, nonce: initialNonce + index })),
    );
    expect(
      await chain.getTransactionCount({
        address: account.address,
        blockTag: 'latest',
      }),
    ).toBe(initialNonce + expected.length);
  }

  it('随机注入 RPC 故障及广播后断线，所有重发的原始交易完全一样', async () => {
    const injected = shuffledFaults(20261207);
    faults = [...injected];
    disconnectAfterForward = true;
    beforeBroadcast = async (raw) => {
      expect(storedHashes).toContain(keccak256(raw));
    };

    const record = await createSender().send('open:断线', transfer);

    expect(record.status).toBe('confirmed');
    expect(record.attempts).toHaveLength(1);
    expect(rawRequests).toEqual(
      Array<Hex>(injected.length + 2).fill(record.attempts[0].rawTransaction),
    );
    expect(record.attempts[0].maxPriorityFeePerGas).toBe(parseGwei('1'));
    expect(record.attempts[0].maxFeePerGas).toBe(parseGwei('40'));
    await assertMined([record.attempts[0].hash]);
  });

  it('落库失败不会广播', async () => {
    store.insert = async () => {
      throw new Error('测试存储不可用');
    };

    await expect(
      createSender().send('open:存储故障', transfer),
    ).rejects.toThrow('测试存储不可用');

    expect(rawRequests).toEqual([]);
    await assertMined([]);
  });

  it('重试额度耗尽后，之后的运行按记录恢复已签名的原始交易', async () => {
    faults = ['method', 'method'];
    const sending = createSender({ maxRetries: 1 }).send('open:续跑', transfer);
    await expect(sending).rejects.toMatchObject({
      phase: 'broadcast',
      kind: 'transient',
    });
    await expect(sending).rejects.toHaveProperty(
      'transactionHash',
      records.get('open:续跑')?.attempts[0].hash,
    );
    await expect(sending).rejects.not.toThrow(/http:\/\/|Request body|0x02/);
    await expect(sending).rejects.not.toHaveProperty('cause');
    expect(rawRequests).toHaveLength(2);
    await assertMined([]);

    const record = await createSender().resume('open:续跑');

    expect(record?.status).toBe('confirmed');
    expect(record?.attempts).toHaveLength(1);
    expect(new Set(rawRequests).size).toBe(1);
    expect(rawRequests).toHaveLength(3);
    await assertMined([record!.attempts[0].hash]);
  });

  it('主 RPC 读取和广播发生瞬时故障时切换备用 RPC，且仅发送已持久化的原始交易', async () => {
    readFailures = 1;
    faults = ['rate'];
    const sender = createSender({ fallbackRpcUrl: upstream, maxRetries: 0 });

    const record = await sender.send('open:备用节点', transfer);

    expect(record.status).toBe('confirmed');
    expect(record.attempts).toHaveLength(1);
    expect(rawRequests).toEqual([record.attempts[0].rawTransaction]);
    await assertMined([record.attempts[0].hash]);
  });

  it('普通重试次数为零时仍对 429 退避并重发同一签名', async () => {
    faults = ['rate', 'rate'];
    const started = Date.now();
    const record = await createSender({ maxRetries: 0 }).send(
      'open:限流恢复',
      transfer,
    );
    expect(record.status).toBe('confirmed');
    expect(rawRequests).toEqual(
      Array(3).fill(record.attempts[0].rawTransaction),
    );
    expect(Date.now() - started).toBeGreaterThanOrEqual(2_300);
    await assertMined([record.attempts[0].hash]);
  });

  it('主 RPC 暂未返回收据时以备用 RPC 查到的真实回执为准', async () => {
    const sender = createSender({
      fallbackRpcUrl: upstream,
      externalNonceConfirmationMs: 0,
    });
    const record = await sender.send('open:主节点收据滞后', transfer, {
      deferReceipt: true,
    });
    hideReceipts = true;

    expect(await sender.resume(record.businessKey)).toMatchObject({
      status: 'confirmed',
      receipt: { transactionHash: record.attempts[0].hash },
    });
    expect(rawRequests).toHaveLength(1);
  });

  it('备用 RPC 无法核实缺失回执时只保留待定及已消耗 nonce 的签名保护', async () => {
    const sender = createSender({
      fallbackRpcUrl: `${rpcUrl}/unavailable`,
      externalNonceConfirmationMs: 0,
      maxRetries: 0,
      rpcRetryBudgetMs: 750,
    });
    const record = await sender.send('open:备用节点不可用', transfer, {
      deferReceipt: true,
    });
    hideReceipts = true;

    await expect(sender.resume(record.businessKey)).rejects.toMatchObject({
      kind: 'transient',
    });
    expect(records.get(record.businessKey)).toMatchObject({
      status: 'pending',
      externalNonceObservedAt: expect.any(Number),
    });
    expect(rawRequests).toHaveLength(1);
  });

  it('库外交易消耗 nonce 并经过确认期后保留完整替换链，后续业务使用下一 nonce', async () => {
    await anvil.setAutomine(false);
    const sender = createSender({
      replacementAfterMs: 0,
      externalNonceConfirmationMs: 120_000,
    });
    const key = 'open:库外占用';
    await sender.send(key, transfer);
    const replacement = await sender.resume(key);
    expect(replacement?.attempts).toHaveLength(2);
    const outside = await account.signTransaction({
      ...transfer,
      value: 2n,
      chainId: foundry.id,
      nonce: initialNonce,
      gas: 21_000n,
      maxFeePerGas: parseGwei('100'),
      maxPriorityFeePerGas: parseGwei('10'),
      type: 'eip1559',
    });
    const externalHash = await chain.sendRawTransaction({
      serializedTransaction: outside,
    });
    await anvil.mine({ blocks: 1 });

    const observed = await sender.resume(key);
    expect(observed).toMatchObject({
      status: 'pending',
      externalNonceObservedAt: expect.any(Number),
    });
    expect(rawRequests).toHaveLength(2);

    const now = vi
      .spyOn(Date, 'now')
      .mockReturnValue(observed!.externalNonceObservedAt! + 1_000);
    try {
      staleLatestReads = 1;
      expect(await sender.resume(key)).toEqual(observed);
      expect(rawRequests).toHaveLength(2);
      now.mockReturnValue(observed!.externalNonceObservedAt! + 120_000);
      const restarted = createSender({
        replacementAfterMs: 0,
        externalNonceConfirmationMs: 120_000,
      });
      const terminal = await restarted.resume(key);
      expect(terminal?.status).toBe('superseded_external');
      expect(terminal?.attempts.map(({ hash }) => hash)).toEqual(
        replacement!.attempts.map(({ hash }) => hash),
      );
      expect(await restarted.send(key, transfer)).toEqual(terminal);
      const next = await restarted.send('open:后续', transfer);
      expect(next.nonce).toBe(initialNonce + 1);
      expect(rawRequests).toHaveLength(3);
      await anvil.mine({ blocks: 1 });
      await assertMined([externalHash, next.attempts[0].hash]);
    } finally {
      now.mockRestore();
    }
  });

  it('持久化但尚未广播的记录占用 nonce，恢复后其他业务才可发送', async () => {
    const sender = createSender({ maxRetries: 0 });
    faults = ['method'];
    await expect(sender.send('open:占用', transfer)).rejects.toThrow();
    await expect(sender.send('open:其他', transfer)).rejects.toMatchObject({
      name: 'TransactionNonceReservedError',
      businessKey: 'open:占用',
      nonce: initialNonce,
    });
    expect(rawRequests).toHaveLength(1);

    const persisted = records.get('open:占用')!;
    records.set('open:占用', {
      ...persisted,
      from: persisted.from.toLowerCase() as Hex,
    });
    const first = await sender.resume('open:占用');
    const second = await sender.send('open:其他', transfer);

    expect(rawRequests.slice(0, 2)).toEqual([
      persisted.attempts[0].rawTransaction,
      persisted.attempts[0].rawTransaction,
    ]);
    await assertMined([first!.attempts[0].hash, second.attempts[0].hash]);
  });

  it('上链回滚为终态，同业务键保留原交易及回执', async () => {
    await anvil.setCode({ address: recipient, bytecode: '0x60006000fd' });
    const sender = createSender();
    const record = await sender.send('open:上链回滚', {
      ...transfer,
      gas: 30_000n,
    });

    expect(record.status).toBe('reverted');
    expect(record.receipt?.status).toBe('reverted');
    expect(record.attempts[0].status).toBe('reverted');
    expect(await sender.resume(record.businessKey)).toEqual(record);
    expect(await sender.send(record.businessKey, transfer)).toEqual(record);
    expect(rawRequests).toHaveLength(1);
    await assertMined([record.attempts[0].hash]);
  });

  it.each(['method', 'fee'] as const)(
    '广播持续因 %s 失败且确认期限已到，可以提价恢复',
    async (fault) => {
      const sender = createSender({ maxRetries: 0, replacementAfterMs: 0 });
      faults = [fault, fault];
      beforeBroadcast = async () => {
        if (rawRequests.length === 1) {
          baseFeeChanged = true;
          await anvil.setNextBlockBaseFeePerGas({
            baseFeePerGas: parseGwei('50'),
          });
          await anvil.mine({ blocks: 1 });
        }
      };
      await expect(
        sender.send('open:广播失败后提价', transfer),
      ).rejects.toThrow();

      const record = await sender.resume('open:广播失败后提价');

      expect(record?.status).toBe('confirmed');
      const [original, replacement] = record!.attempts;
      expect(rawRequests).toEqual([
        original.rawTransaction,
        original.rawTransaction,
        replacement.rawTransaction,
      ]);
      expect(replacement.replaces).toBe(original.hash);
      expect(replacement.maxFeePerGas).toBe(parseGwei('100'));
      await assertMined([replacement.hash]);
    },
  );

  it('同一账户的两个并发请求依序使用 pending nonce', async () => {
    await anvil.setAutomine(false);
    const sender = createSender();
    const [first, second] = await Promise.all([
      sender.send('open:并发一', transfer),
      sender.send('open:并发二', transfer),
    ]);

    expect(nonceTags).toEqual(['pending', 'pending']);
    expect([first.nonce, second.nonce]).toEqual([
      initialNonce,
      initialNonce + 1,
    ]);
    expect(rawRequests).toHaveLength(2);
    await anvil.mine({ blocks: 1 });
    await assertMined([first.attempts[0].hash, second.attempts[0].hash]);
  });

  it('业务键未终结时返回原记录，连改变参数也不会新增签名或广播', async () => {
    await anvil.setAutomine(false);
    const sender = createSender({ replacementAfterMs: 0 });
    const record = await sender.send('open:幂等', transfer);
    const retry = await sender.send('open:幂等', { ...transfer, value: 2n });

    expect(retry).toEqual(record);
    expect(rawRequests).toHaveLength(1);
    expect(records.size).toBe(1);
    await anvil.mine({ blocks: 1 });
    await assertMined([record.attempts[0].hash]);
  });

  it('卡单后按同 nonce 提高两项费用，只有替换交易确认', async () => {
    await anvil.setAutomine(false);
    const sender = createSender({ replacementAfterMs: 0 });
    const first = await sender.send('open:提价', transfer);
    await sender.resume(first.businessKey);
    expect(rawRequests).toHaveLength(2);
    const original = parseTransaction(rawRequests[0] as `0x02${string}`);
    const replacement = parseTransaction(rawRequests[1] as `0x02${string}`);
    expect(replacement.nonce).toBe(original.nonce);
    expect(replacement.gas).toBe(original.gas);
    expect(replacement.to?.toLowerCase()).toBe(recipient.toLowerCase());
    expect(replacement.value).toBe(transfer.value);
    expect(replacement.maxFeePerGas! * 8n).toBeGreaterThanOrEqual(
      original.maxFeePerGas! * 9n,
    );
    expect(replacement.maxPriorityFeePerGas! * 8n).toBeGreaterThanOrEqual(
      original.maxPriorityFeePerGas! * 9n,
    );
    await anvil.mine({ blocks: 1 });

    const result = await sender.resume(first.businessKey);

    const replacementHash = keccak256(rawRequests[1]);
    expect(result?.receipt?.transactionHash).toBe(replacementHash);
    expect(
      result?.attempts.map(({ status, replaces }) => ({ status, replaces })),
    ).toEqual([
      { status: 'replaced', replaces: undefined },
      { status: 'confirmed', replaces: first.attempts[0].hash },
    ]);
    await assertMined([replacementHash]);
  });

  it('替换已落库但原交易抢先上链时，归并到原交易回执', async () => {
    await anvil.setAutomine(false);
    const sender = createSender({ replacementAfterMs: 0 });
    const first = await sender.send('open:竞争', transfer);
    beforeBroadcast = async (raw) => {
      expect(storedHashes).toContain(keccak256(raw));
      await anvil.mine({ blocks: 1 });
    };

    const result = await sender.resume(first.businessKey);

    expect(rawRequests).toHaveLength(2);
    expect(result?.receipt?.transactionHash).toBe(first.attempts[0].hash);
    expect(result?.attempts.map(({ status }) => status)).toEqual([
      'confirmed',
      'replaced',
    ]);
    await anvil.mine({ blocks: 1 });
    await assertMined([first.attempts[0].hash]);
  });
});
