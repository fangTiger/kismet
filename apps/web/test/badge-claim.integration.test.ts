import { kismetBadgeAbi } from 'kismet-sdk';
import {
  createPublicClient,
  createWalletClient,
  http,
  type Address,
} from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import { foundry } from 'viem/chains';
import { expect, it } from 'vitest';
import { createTestDb } from '../src/server/db/testing';
import { createIndexer } from '../src/server/indexer/indexer';
import { createBadgeIssuer } from '../src/server/users/badge';
import { createAnvilFixture } from './anvil-fixture';

const mnemonic = 'test test test test test test test test test test test junk';
const account = (addressIndex: number) =>
  mnemonicToAccount(mnemonic, { addressIndex });

it('用 API 签发的徽章签名在 Anvil 领取，并拒绝他人使用和再次签发', async () => {
  const fixture = await createAnvilFixture();
  const database = await createTestDb();
  try {
    const transport = http(fixture.rpcUrl);
    const rpc = createPublicClient({ chain: foundry, transport });
    const wallet = createWalletClient({ chain: foundry, transport });
    const indexer = createIndexer({
      db: database.db,
      rpc,
      deployment: fixture.deployment,
    });
    await indexer.advance(fixture.buy.blockNumber, {
      deadline: Date.now() + 30_000,
      canContinue: async () => true,
    });

    const deployment = {
      ...fixture.deployment,
      config: {
        ...fixture.deployment.config,
        deployer: account(0).address,
        hotWallet: account(1).address,
        highPriv: account(2).address,
        integrator: account(5).address,
      },
    };
    // 完整市场夹具已领取类型 1，这里用同一合约验证服务签发类型 2。
    const issue = createBadgeIssuer(deployment, {
      badgeType: 2n,
      minimumTrades: 1,
      signer: () => account(6),
      currentBlockTime: async () => (await rpc.getBlock()).timestamp,
      simulateClaim: (claim) => rpc.simulateContract(claim),
    });
    await expect(issue(database.db, fixture.recipient)).rejects.toMatchObject({
      status: 403,
      code: 'badge_ineligible',
    });
    const issued = await issue(database.db, fixture.trader);
    const claim = {
      address: deployment.addresses.badge,
      abi: kismetBadgeAbi,
      functionName: 'claim',
      args: [BigInt(issued.badgeType), BigInt(issued.expiry), issued.signature],
    } as const;
    expect(BigInt(issued.expiry) - (await rpc.getBlock()).timestamp).toBe(900n);
    await expect(
      rpc.simulateContract({
        ...claim,
        account: fixture.recipient,
      }),
    ).rejects.toThrow('InvalidClaimSignature');
    const hash = await wallet.writeContract({
      ...claim,
      account: fixture.trader as Address,
    });
    const receipt = await rpc.waitForTransactionReceipt({ hash });
    expect(receipt.status).toBe('success');
    expect(
      await rpc.readContract({
        address: deployment.addresses.badge,
        abi: kismetBadgeAbi,
        functionName: 'ownerOf',
        args: [2n],
      }),
    ).toBe(fixture.trader);
    // 领取回执此时尚未进索引，签发服务仍应读取最新链状态并拒发。
    await expect(issue(database.db, fixture.trader)).rejects.toMatchObject({
      status: 409,
      code: 'badge_already_claimed',
    });
  } finally {
    await Promise.all([fixture.stop(), database.close()]);
  }
}, 210_000);
