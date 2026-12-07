import { getDeploymentFromEnv } from 'kismet-sdk';
import { privateKeyToAccount } from 'viem/accounts';
import { createArcServerClient } from '../arc-rpc';
import { apiErrorResponse } from '../api/http';
import { withDb } from '../db/client';
import { lower } from '../indexer/events';
import { createBadgeIssuer } from './badge';
import { createUserWriteHandlers } from './write-handlers';
import { writeDeploymentEnabled } from './write-policy';

function arcUserWriteHandlers() {
  const deployment = getDeploymentFromEnv();
  const rpc = createArcServerClient();
  const badgeClaim = createBadgeIssuer(deployment, {
    signer: () => {
      const key = process.env.BADGE_SIGNER_PRIVATE_KEY;
      if (!key || !/^0x[0-9a-fA-F]{64}$/.test(key))
        throw new Error('未配置有效的徽章签名者私钥');
      return privateKeyToAccount(key as `0x${string}`);
    },
    currentBlockTime: async () =>
      (await rpc.getBlock({ blockTag: 'latest' })).timestamp,
    simulateClaim: (claim) => rpc.simulateContract(claim),
  });
  return createUserWriteHandlers(withDb, {
    chainId: deployment.chainId,
    controller: lower(deployment.addresses.controller),
    canWrite: writeDeploymentEnabled,
    headBlock: () => rpc.getBlockNumber({ cacheTime: 0 }),
    // viem 先检查 EOA 签名，再按 ERC-1271 或 ERC-6492 校验智能账户。
    verifyMessage: (input) => rpc.verifyMessage({ ...input, mode: 'eoa' }),
    badgeClaim,
  });
}

export async function runArcUserWrite(
  operation: keyof ReturnType<typeof arcUserWriteHandlers>,
  request: Request,
) {
  try {
    return await arcUserWriteHandlers()[operation](request);
  } catch (error) {
    return apiErrorResponse(error, 'user-api', operation);
  }
}
