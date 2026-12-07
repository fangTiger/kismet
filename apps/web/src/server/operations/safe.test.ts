import { questions } from '../db/schema';
import { createTestDb } from '../db/testing';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import {
  decodeFunctionData,
  encodeFunctionData,
  keccak256,
  parseAbi,
  toHex,
  zeroAddress,
  type Address,
  type Hash,
  type Hex,
  type PublicClient,
} from 'viem';
import { kismetAdaptorAbi } from 'kismet-sdk';
import { exportSafeFinalisations } from './safe';

const address = (value: number) => toHex(value, { size: 20 }) as Address;
const hash = (value: number) => toHex(value, { size: 32 }) as Hash;
const adaptor = address(1);
const safe = address(2);
const deployment = {
  chainId: 5042002,
  addresses: { adaptor, controller: address(3) },
};
const multisend = '0x9641d764fc13c8B624c04430C7356C1C7C8102e2';
const multisendAbi = parseAbi([
  'function multiSend(bytes transactions) payable',
]);
let database: Awaited<ReturnType<typeof createTestDb>>;

beforeAll(async () => {
  database = await createTestDb();
});

beforeEach(async () => {
  await database.db.delete(questions);
});

afterAll(async () => {
  await database?.close();
});

async function addQuestion(
  id: number,
  fields: Partial<typeof questions.$inferInsert> = {},
) {
  await database.db.insert(questions).values({
    chainId: deployment.chainId,
    questionId: hash(id),
    oracle: adaptor,
    creator: adaptor,
    title: '待终裁市场',
    timestampEnd: 500n,
    ancillaryData: '0x',
    answer: 1n,
    status: 'resolved',
    resolvedAt: 600n,
    ...fields,
  });
}

function createRpc() {
  let nonce = 3n;
  let digest = hash(123);
  const call = vi.fn<
    (input: {
      account: Address;
      to: Address;
      data: string;
      blockNumber: bigint;
    }) => Promise<object>
  >(async () => ({}));
  const readContract = vi.fn(
    async (input: {
      functionName: string;
      args?: readonly unknown[];
      blockNumber: bigint;
    }): Promise<bigint | boolean | Hash> => {
      switch (input.functionName) {
        case 'DISPUTE_WINDOW':
          return 100n;
        case 'getOutcomeAnswer':
          return 1n;
        case 'isFinalised':
          return false;
        case 'resolvedAt':
          return 600n;
        case 'nonce':
          return nonce;
        case 'getTransactionHash':
          return digest;
        default:
          throw new Error('未预期的链上查询');
      }
    },
  );
  const getBlock = vi.fn(async () => ({ number: 90n, timestamp: 700n }));
  return {
    rpc: { call, readContract, getBlock } as unknown as PublicClient,
    setNonce(value: bigint) {
      nonce = value;
    },
    setDigest(value: Hash) {
      digest = value;
    },
    call,
    readContract,
  };
}

it('按同一区块模拟逐笔终裁，排除未满窗口、撤销、已终裁及模拟失败市场', async () => {
  await addQuestion(1, {
    status: 'unresolved',
    answer: 0n,
    lastUnresolvedAt: 610n,
  });
  await addQuestion(2, { resolvedAt: 601n });
  await addQuestion(3, { status: 'finalised', finalisedAt: 699n });
  await addQuestion(4);
  await addQuestion(5);
  const { rpc, call, readContract } = createRpc();
  call.mockRejectedValueOnce(new Error('终裁模拟失败'));
  const reportSimulationFailure = vi.fn(async () => {});
  const exported = await exportSafeFinalisations({
    db: database.db,
    rpc,
    deployment,
    safe,
    reportSimulationFailure,
  });
  const expectedCall = encodeFunctionData({
    abi: kismetAdaptorAbi,
    functionName: 'finalise',
    args: [hash(5)],
  });
  expect(call).toHaveBeenCalledTimes(2);
  expect(call).toHaveBeenLastCalledWith({
    account: safe,
    to: adaptor,
    data: expectedCall,
    blockNumber: 90n,
  });
  expect(reportSimulationFailure).toHaveBeenCalledExactlyOnceWith(hash(4));
  expect(exported).toMatchObject({
    safe,
    to: multisend,
    value: '0',
    operation: 1,
    safeTxGas: '0',
    baseGas: '0',
    gasPrice: '0',
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
    nonce: '3',
    safeTxHash: hash(123),
    questionIds: [hash(5)],
    previousInvalidated: false,
  });
  const decoded = decodeFunctionData({
    abi: multisendAbi,
    data: exported!.data,
  });
  expect(decoded.args).toEqual([
    `0x00${adaptor.slice(2)}${hash(0).slice(2)}${hash(36).slice(2)}${expectedCall.slice(2)}`,
  ]);
  expect(readContract).toHaveBeenLastCalledWith({
    address: safe,
    abi: expect.any(Array),
    functionName: 'getTransactionHash',
    args: [
      multisend,
      0n,
      exported!.data,
      1,
      0n,
      0n,
      0n,
      zeroAddress,
      zeroAddress,
      3n,
    ],
    blockNumber: 90n,
  });
  expect(exported!.command).toContain('--operation delegatecall');
  expect(exported!.command).toContain(
    `--expect-safe-nonce 3 --expect-safe-tx-hash ${hash(123)}`,
  );
});

it('集合变化时即使 Safe nonce 未变也作废旧哈希', async () => {
  await addQuestion(1);
  const { rpc, readContract } = createRpc();
  const read = readContract.getMockImplementation()!;
  readContract.mockImplementation(async (input) =>
    input.functionName === 'getTransactionHash'
      ? keccak256(input.args?.[2] as Hex)
      : read(input),
  );
  const options = { db: database.db, rpc, deployment, safe };
  const first = await exportSafeFinalisations(options);
  const previousSafeTxHash = first!.safeTxHash;
  await expect(
    exportSafeFinalisations({ ...options, previousSafeTxHash }),
  ).resolves.toMatchObject({ previousInvalidated: false });

  await addQuestion(2);
  const next = await exportSafeFinalisations({
    ...options,
    previousSafeTxHash,
  });
  expect(next).toMatchObject({
    nonce: first!.nonce,
    questionIds: [hash(1), hash(2)],
    previousInvalidated: true,
  });
  expect(next?.safeTxHash).not.toBe(previousSafeTxHash);
});

it('按最新 Safe nonce 重生成并标记旧哈希失效，单批最多十笔', async () => {
  for (let id = 1; id <= 11; id += 1) await addQuestion(id);
  const { rpc, setNonce, setDigest } = createRpc();
  const options = { db: database.db, rpc, deployment, safe };
  const first = await exportSafeFinalisations(options);
  expect(first?.questionIds).toHaveLength(10);
  setNonce(4n);
  setDigest(hash(124));
  const next = await exportSafeFinalisations({
    ...options,
    previousSafeTxHash: first?.safeTxHash,
  });
  expect(next).toMatchObject({
    nonce: '4',
    safeTxHash: hash(124),
    previousInvalidated: true,
  });
  await expect(
    exportSafeFinalisations({ ...options, batchSize: 11 }),
  ).rejects.toThrow('1 至 10');
});

it('跳过索引尚未反映的撤销、终裁及新一轮争议窗口', async () => {
  for (let id = 1; id <= 3; id += 1) await addQuestion(id);
  const { rpc, call, readContract } = createRpc();
  readContract.mockImplementation(async (input) => {
    switch (input.functionName) {
      case 'DISPUTE_WINDOW':
        return 100n;
      case 'getOutcomeAnswer':
        return input.args?.[0] === hash(1) ? 0n : 1n;
      case 'isFinalised':
        return input.args?.[0] === hash(2);
      case 'resolvedAt':
        return input.args?.[0] === hash(3) ? 601n : 600n;
      default:
        throw new Error('未预期的链上查询');
    }
  });
  await expect(
    exportSafeFinalisations({ db: database.db, rpc, deployment, safe }),
  ).resolves.toBeNull();
  expect(call).not.toHaveBeenCalled();
});
