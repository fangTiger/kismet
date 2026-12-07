import { and, eq } from 'drizzle-orm';
import { kismetBadgeAbi } from 'kismet-sdk';
import {
  BaseError,
  ContractFunctionRevertedError,
  maxUint256,
  type Address,
  type LocalAccount,
} from 'viem';
import { ApiError } from '../api/http';
import type { Database } from '../db/client';
import { trades } from '../db/schema';
import { readSystemAddresses } from '../points/system-addresses';

type SystemAddressDeployment = Parameters<typeof readSystemAddresses>[1];
type BadgeDeployment = SystemAddressDeployment & {
  addresses: { badge: Address };
};
const claimLifetime = 15n * 60n;
const claimTypes = {
  Claim: [
    { name: 'recipient', type: 'address' },
    { name: 'badgeType', type: 'uint256' },
    { name: 'expiry', type: 'uint256' },
  ],
} as const;

interface BadgeIssuerOptions {
  badgeType?: bigint;
  minimumTrades?: number;
  signer: () => LocalAccount;
  currentBlockTime: () => Promise<bigint>;
  simulateClaim: (claim: {
    address: Address;
    abi: typeof kismetBadgeAbi;
    account: Address;
    blockTag: 'latest';
    functionName: 'claim';
    args: readonly [bigint, bigint, `0x${string}`];
  }) => Promise<unknown>;
}

export function configuredBadgeMinimumTrades() {
  const raw = process.env.BADGE_MINIMUM_TRADES ?? '1';
  const minimum = Number(raw);
  if (!/^[1-9][0-9]*$/.test(raw) || !Number.isSafeInteger(minimum))
    throw new RangeError('BADGE_MINIMUM_TRADES 必须是正整数');
  return minimum;
}

export function configuredBadgeType() {
  const raw = process.env.BADGE_TYPE ?? '1';
  if (!/^\d{1,78}$/.test(raw) || BigInt(raw) > maxUint256)
    throw new RangeError('BADGE_TYPE 必须是 uint256 十进制整数');
  return BigInt(raw);
}

export async function badgeEligibility(
  db: Database,
  deployment: SystemAddressDeployment,
  recipient: Address,
  minimumTrades = configuredBadgeMinimumTrades(),
) {
  const address = recipient.toLowerCase() as Address;
  const system = await readSystemAddresses(db, deployment);
  if (system.has(address)) return false;
  const [trade] = await db
    .select({ txHash: trades.txHash })
    .from(trades)
    .where(
      and(eq(trades.chainId, deployment.chainId), eq(trades.user, address)),
    )
    .offset(minimumTrades - 1)
    .limit(1);
  return trade !== undefined;
}

export function createBadgeIssuer(
  deployment: BadgeDeployment,
  options: BadgeIssuerOptions,
) {
  return async (db: Database, recipient: Address) => {
    if (
      !(await badgeEligibility(
        db,
        deployment,
        recipient,
        options.minimumTrades,
      ))
    )
      throw new ApiError(403, 'badge_ineligible', '该地址未达到徽章领取条件');
    const badgeType = options.badgeType ?? configuredBadgeType();
    const expiry = (await options.currentBlockTime()) + claimLifetime;
    const address = deployment.addresses.badge;
    const signature = await options.signer().signTypedData({
      domain: {
        name: 'KismetBadge',
        version: '1',
        chainId: deployment.chainId,
        verifyingContract: address,
      },
      types: claimTypes,
      primaryType: 'Claim',
      message: { recipient, badgeType, expiry },
    });
    try {
      // 合约未公开 claimed 查询。以领取人身份模拟验证最新状态、签名者和领取资格。
      await options.simulateClaim({
        address,
        abi: kismetBadgeAbi,
        account: recipient,
        blockTag: 'latest',
        functionName: 'claim',
        args: [badgeType, expiry, signature],
      });
    } catch (error) {
      const reverted =
        error instanceof BaseError &&
        error.walk((cause) => cause instanceof ContractFunctionRevertedError);
      if (
        reverted instanceof ContractFunctionRevertedError &&
        reverted.data?.errorName === 'BadgeAlreadyClaimed'
      )
        throw new ApiError(409, 'badge_already_claimed', '该地址已领取此徽章');
      throw error;
    }
    return {
      signature,
      badgeType: badgeType.toString(),
      expiry: expiry.toString(),
    };
  };
}
