import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { ftControllerV2Abi, kismetAdaptorAbi } from 'kismet-sdk';
import {
  createPublicClient,
  http,
  parseAbi,
  type Address,
  type Hash,
  type Hex,
} from 'viem';
import { foundry } from 'viem/chains';
import { expect, it } from 'vitest';
import { questions } from '../src/server/db/schema';
import { createTestDb } from '../src/server/db/testing';
import { exportSafeFinalisations } from '../src/server/operations/safe';

const fixturePath = process.env.SAFE_BATCH_FIXTURE;
const exec = promisify(execFile);
const nonceAbi = parseAbi(['function nonce() view returns (uint256)']);

interface SafeBatchFixture {
  rpcUrl: string;
  safe: Address;
  adaptor: Address;
  controller: Address;
  questionIds: Hash[];
  data: Hex;
  safeTxHash: Hash;
  nonce: string;
}

// 合约演练脚本在独立 Anvil 上准备实际待终裁市场和 2/3 Safe。
it.skipIf(!fixturePath)(
  '把后台导出的交易经 safe-exec.sh 广播并终裁两道题',
  async () => {
    const fixtureFile = fixturePath!;
    const fixture = JSON.parse(
      await readFile(fixtureFile, 'utf8'),
    ) as SafeBatchFixture;
    const { rpcUrl, adaptor, controller, safe, questionIds } = fixture;
    const cwd = dirname(fixtureFile);
    const rpc = createPublicClient({ chain: foundry, transport: http(rpcUrl) });
    const { db, close } = await createTestDb();
    try {
      const controllerContract = {
        address: controller,
        abi: ftControllerV2Abi,
      } as const;
      const rows = await Promise.all(
        questionIds.map(async (questionId) => ({
          chainId: foundry.id,
          questionId,
          oracle: adaptor.toLowerCase() as Address,
          creator: adaptor.toLowerCase() as Address,
          title: questionId,
          timestampEnd: await rpc.readContract({
            ...controllerContract,
            functionName: 'getOutcomeEnd',
            args: [questionId],
          }),
          ancillaryData: '0x' as const,
          answer: 1n,
          resolvedAt: await rpc.readContract({
            address: adaptor,
            abi: kismetAdaptorAbi,
            functionName: 'resolvedAt',
            args: [questionId],
          }),
          status: 'resolved' as const,
        })),
      );
      await db.insert(questions).values(rows);
      const transaction = await exportSafeFinalisations({
        db,
        rpc,
        deployment: { chainId: foundry.id, addresses: { adaptor, controller } },
        safe,
      });
      expect(transaction).toMatchObject({
        data: fixture.data,
        nonce: fixture.nonce,
        safeTxHash: fixture.safeTxHash,
        operation: 1,
      });
      expect(transaction!.questionIds).toHaveLength(2);

      const { stdout } = await exec(
        'bash',
        [
          'script/safe-exec.sh',
          '--rpc-url',
          rpcUrl,
          '--safe',
          transaction!.safe,
          '--to',
          transaction!.to,
          '--data',
          transaction!.data,
          '--operation',
          'delegatecall',
          '--expect-safe-nonce',
          transaction!.nonce,
          '--expect-safe-tx-hash',
          transaction!.safeTxHash,
          '--owner-key',
          'SAFE_OWNER_1_PRIVATE_KEY',
          '--owner-key',
          'SAFE_OWNER_2_PRIVATE_KEY',
          '--executor-key',
          'SAFE_EXECUTOR_PRIVATE_KEY',
        ],
        {
          cwd,
          timeout: 30_000,
          env: {
            ...process.env,
            SAFE_EXEC_STATE_DIR: join(cwd, 'safe-export-state'),
          },
        },
      );
      const hash = stdout.trim();
      expect(hash).toMatch(/^0x[0-9a-f]{64}$/);
      const receipt = await rpc.getTransactionReceipt({ hash: hash as Hash });
      expect(receipt.status).toBe('success');
      expect(
        await rpc.readContract({
          address: safe,
          abi: nonceAbi,
          functionName: 'nonce',
        }),
      ).toBe(BigInt(fixture.nonce) + 1n);
      for (const questionId of questionIds) {
        expect(
          await rpc.readContract({
            ...controllerContract,
            functionName: 'isFinalised',
            args: [questionId],
          }),
        ).toBe(true);
      }
    } finally {
      await close();
    }
  },
  45_000,
);
