import {
  getDeploymentFromEnv,
  kismetAdaptorAbi,
  powerCurveAbi,
} from 'kismet-sdk';
import { createTransactionSender, rpcTimeoutMs } from 'kismet-sdk/server';
import { erc20Abi, getAddress, isAddress, type Hash, type Hex } from 'viem';
import { createArcServerClient } from '../arc-rpc';
import type { Database } from '../db/client';
import { createDbTransactionSenderPersistence } from '../db/transaction-sender';
import { createAlertSink } from '../monitoring/alerts';
import { createMarketOperations } from './markets';
import { createQuestionBank } from './questions';
import { exportSafeFinalisations } from './safe';
import { createOperationsSender, reportExternalNonce } from './sender';

export function canWriteOperations(env = process.env) {
  return (
    !env.VERCEL_ENV ||
    env.VERCEL_ENV === 'production' ||
    (env.VERCEL_ENV === 'preview' && env.VERCEL_GIT_COMMIT_REF === 'staging')
  );
}

export function createArcOperations(db: Database, deadline?: number) {
  const rpc = createArcServerClient({ deadline });
  const deployment = getDeploymentFromEnv();
  const { chainId, addresses, config } = deployment;
  const report = createAlertSink(db);
  const key = canWriteOperations()
    ? process.env.HOT_WALLET_PRIVATE_KEY
    : undefined;
  if (key && !/^0x[0-9a-f]{64}$/i.test(key))
    throw new Error('热钱包私钥格式无效');
  if (
    key &&
    ((process.env.VERCEL_ENV === 'production' &&
      process.env.KISMET_DEPLOYMENT === 'drill') ||
      (process.env.VERCEL_ENV === 'preview' &&
        process.env.KISMET_DEPLOYMENT !== 'drill'))
  )
    throw new Error('热钱包与部署环境不匹配');

  const persistence = createDbTransactionSenderPersistence(db, chainId);
  const sender = key
    ? createOperationsSender(
        db,
        chainId,
        {
          ...persistence,
          sender: createTransactionSender({
            chainId,
            rpcTimeoutMs: rpcTimeoutMs(),
            rpcDeadline: deadline,
            privateKey: key as Hex,
            rpcUrl: rpc.chain.rpcUrls.default.http[0],
            fallbackRpcUrl: rpc.chain.rpcUrls.default.http[1],
            externalNonceConfirmationMs: Number(
              process.env.TX_EXTERNAL_NONCE_CONFIRMATION_MS ?? 120_000,
            ),
            onExternalNonceSuperseded: reportExternalNonce(report),
            ...persistence,
          }),
        },
        report,
        deadline,
      )
    : undefined;

  const bank = createQuestionBank({
    db,
    chainId,
    tick: () =>
      rpc.readContract({
        address: addresses.curve,
        abi: powerCurveAbi,
        functionName: 'tick',
      }),
    titleUsed: (hash) =>
      rpc.readContract({
        address: addresses.adaptor,
        abi: kismetAdaptorAbi,
        functionName: 'titleUsed',
        args: [hash],
      }),
    seedBalance:
      sender &&
      (() =>
        rpc.readContract({
          address: config.collateral,
          abi: erc20Abi,
          functionName: 'balanceOf',
          args: [sender.address],
        })),
    withWalletLock: sender?.withWalletLock,
    verifyLease: sender?.verifyLease,
  });
  const operations = createMarketOperations({
    db,
    rpc,
    chainId,
    addresses,
    collateral: config.collateral,
    sender,
    report,
    openLeadSeconds: Number(process.env.MARKET_OPEN_LEAD_SECONDS ?? 7_200),
    resolutionReceiptWaitMs: Number(
      process.env.RESOLUTION_RECEIPT_WAIT_MS ?? 8_000,
    ),
  });

  return {
    ...bank,
    ...operations,
    rpc,
    deployment,
    report,
    wallet: sender?.address,
    operationsSender: sender,
    async exportFinalisations(previousSafeTxHash?: Hash) {
      const safe = process.env.FINALISER_SAFE_ADDRESS ?? config.highPriv;
      if (!isAddress(safe)) throw new Error('终裁 Safe 地址无效');
      const transaction = await exportSafeFinalisations({
        db,
        rpc,
        deployment,
        safe: getAddress(safe),
        batchSize: Number(process.env.SAFE_FINALISE_BATCH_SIZE ?? 10),
        previousSafeTxHash,
        reportSimulationFailure: (questionId) =>
          report({
            level: 'warning',
            type: 'safe-finalise-simulation-failed',
            subject: questionId,
            details: { message: 'Safe 终裁模拟失败', safe },
          }),
      });
      return {
        transaction,
        previousInvalidated:
          !!previousSafeTxHash &&
          previousSafeTxHash.toLowerCase() !==
            transaction?.safeTxHash.toLowerCase(),
      };
    },
  };
}
