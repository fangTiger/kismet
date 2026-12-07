import { and, eq, exists, gt, inArray, lte, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { ftControllerV2Abi, kismetBadgeAbi, kismetRouterAbi } from 'kismet-sdk';
import {
  erc20Abi,
  isAddress,
  isHash,
  keccak256,
  parseAbi,
  toBytes,
  zeroAddress,
  zeroHash,
  type Address,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { z } from 'zod';
import type { Database } from '../db/client';
import { governanceEvents, monitorCursor, resolutions } from '../db/schema';
import type { AlertInput, AlertSink } from './alerts';
import { readSnapshot, type MonitorCall, type MonitorRpc } from './chain';
import type { MonitorDeployment } from './monitor';

const role = (name: string) => keccak256(toBytes(name));
const commonAdminAbi = parseAbi([
  'function defaultAdmin() view returns (address)',
  'function pendingDefaultAdmin() view returns (address newAdmin, uint48 acceptSchedule)',
]);
const ownerAbi = parseAbi(['function owner() view returns (address)']);

const roleOverridesSchema = z.array(
  z.object({
    contract: z.string().refine((value) => isAddress(value)),
    role: z.string().refine(isHash),
    accounts: z.array(z.string().refine((value) => isAddress(value))),
  }),
);

function addressFromKey(key: string | undefined): Address | undefined {
  if (!key) return undefined;
  if (!/^0x[0-9a-f]{64}$/i.test(key)) throw new Error('监控使用的私钥格式无效');
  try {
    return privateKeyToAccount(key as `0x${string}`).address;
  } catch {
    throw new Error('监控使用的私钥无效');
  }
}

export function monitorWallet(deployment: MonitorDeployment): Address {
  return (
    addressFromKey(process.env.HOT_WALLET_PRIVATE_KEY) ??
    deployment.config.hotWallet
  );
}

function roleAllowlist(deployment: MonitorDeployment, wallet: Address) {
  const { controller, router, adaptor, badge } = deployment.addresses;
  const { deployer, highPriv } = deployment.config;
  const overrides = process.env.MONITOR_ROLE_ALLOWLIST;
  const entries = [
    ...[controller, router, adaptor, badge].map((contract) => ({
      contract,
      role: zeroHash,
      accounts: [deployer, highPriv],
    })),
    ...['OPERATOR_ROLE', 'GUARDIAN_ROLE', 'UNPAUSER_ROLE'].map((name) => ({
      contract: controller,
      role: role(name),
      accounts: [highPriv],
    })),
    { contract: adaptor, role: role('FINALISER_ROLE'), accounts: [highPriv] },
    ...['CREATOR_ROLE', 'RESOLVER_ROLE'].map((name) => ({
      contract: adaptor,
      role: role(name),
      accounts: [wallet],
    })),
    ...(overrides ? roleOverridesSchema.parse(JSON.parse(overrides)) : []),
  ];

  return new Map(
    entries.map(({ contract, role, accounts }) => [
      `${contract}:${role}`.toLowerCase(),
      new Set(accounts.map((account) => account.toLowerCase())),
    ]),
  );
}

type Level = AlertInput['level'];
const governanceChangeTypes: Readonly<
  Partial<Record<string, readonly [Level, string]>>
> = {
  Upgraded: ['critical', 'governance-upgraded'],
  AdminChanged: ['critical', 'governance-proxy-admin-changed'],
  OwnershipTransferred: ['critical', 'governance-proxy-ownership'],
  RoleRevoked: ['info', 'governance-role-revoked'],
  RoleAdminChanged: ['warning', 'governance-role-admin'],
  DefaultAdminTransferScheduled: ['warning', 'governance-admin-transfer'],
  DefaultAdminTransferCanceled: [
    'warning',
    'governance-admin-transfer-canceled',
  ],
  DefaultAdminDelayChangeScheduled: ['warning', 'governance-admin-delay'],
  DefaultAdminDelayChangeCanceled: ['warning', 'governance-admin-delay'],
  Paused: ['warning', 'governance-paused'],
  Unpaused: ['info', 'governance-unpaused'],
  TradeLimitsSet: ['warning', 'governance-trade-limits'],
  IntegratorConfigSet: ['warning', 'governance-integrator'],
  SetTreasury: ['warning', 'governance-treasury'],
  RouterSet: ['warning', 'governance-router'],
  AdaptorSet: ['warning', 'governance-adaptor'],
  SignerSet: ['warning', 'governance-signer'],
  SetProtocolFeeRate: ['warning', 'governance-parameters'],
  SetProtocolFeeOverride: ['warning', 'governance-parameters'],
  CollateralWhitelist: ['warning', 'governance-parameters'],
  CurveWhitelist: ['warning', 'governance-parameters'],
};

export async function checkIndexedChanges({
  db,
  deployment,
  wallet = monitorWallet(deployment),
  cursorBlock,
  report,
}: {
  db: Database;
  deployment: MonitorDeployment;
  wallet?: Address;
  cursorBlock?: bigint;
  report: AlertSink;
}) {
  const { chainId } = deployment;
  const [cursor] = await db
    .select()
    .from(monitorCursor)
    .where(eq(monitorCursor.chainId, chainId));
  // 部署记录是初始基线，忽略初始化时由代理构造和角色授予产生的日志。
  const from = cursor?.blockNumber ?? BigInt(deployment.blockNumber);
  if (cursorBlock === undefined || cursorBlock <= from) return;

  const proxyAdmins = new Set<string>([
    deployment.addresses.controllerProxyAdmin.toLowerCase(),
    deployment.addresses.routerProxyAdmin.toLowerCase(),
  ]);
  const allowlist = roleAllowlist(deployment, wallet);
  const prior = alias(resolutions, 'prior_resolution');
  const priorResolution = db
    .select({ present: sql`1` })
    .from(prior)
    .where(
      and(
        eq(prior.chainId, resolutions.chainId),
        eq(prior.questionId, resolutions.questionId),
        inArray(prior.kind, ['resolve', 'emergency']),
        sql`(${prior.blockNumber}, ${prior.transactionIndex}, ${prior.logIndex}) <
        (${resolutions.blockNumber}, ${resolutions.transactionIndex}, ${resolutions.logIndex})`,
      ),
    );
  const [events, changes] = await Promise.all([
    db
      .select()
      .from(governanceEvents)
      .where(
        and(
          eq(governanceEvents.chainId, chainId),
          gt(governanceEvents.blockNumber, from),
          lte(governanceEvents.blockNumber, cursorBlock),
        ),
      ),
    db
      .select({
        event: resolutions,
        hasPriorResolution: sql<boolean>`${exists(priorResolution)}`,
      })
      .from(resolutions)
      .where(
        and(
          eq(resolutions.chainId, chainId),
          gt(resolutions.blockNumber, from),
          lte(resolutions.blockNumber, cursorBlock),
          inArray(resolutions.kind, ['resolve', 'unresolve', 'emergency']),
        ),
      ),
  ]);

  for (const {
    address,
    eventName,
    args,
    txHash,
    logIndex,
    blockNumber,
  } of events) {
    let alert = governanceChangeTypes[eventName];
    if (
      eventName === 'OwnershipTransferred' &&
      !proxyAdmins.has(address.toLowerCase())
    )
      continue;
    if (eventName === 'RoleGranted') {
      const key = `${address}:${args.role}`.toLowerCase();
      if (
        typeof args.account !== 'string' ||
        allowlist.get(key)?.has(args.account.toLowerCase())
      )
        continue;
      alert = ['critical', 'governance-role-granted'];
    }
    if (!alert) continue;
    const [level, type] = alert;
    await report({
      level,
      type,
      subject: `${address.toLowerCase()}:${txHash}:${logIndex}`,
      details: {
        ...args,
        address,
        eventName,
        txHash,
        logIndex,
        blockNumber: blockNumber.toString(),
      },
      once: true,
    });
  }

  for (const { event, hasPriorResolution } of changes) {
    const {
      kind,
      previousAnswer,
      answer,
      questionId,
      evidenceUri,
      txHash,
      logIndex,
      blockNumber,
    } = event;
    if (kind === 'resolve' && !hasPriorResolution && previousAnswer === 0n)
      continue;
    const type =
      kind === 'unresolve'
        ? 'resolution-revoked'
        : kind === 'emergency'
          ? 'resolution-emergency'
          : 'resolution-corrected';
    await report({
      level: kind === 'emergency' ? 'critical' : 'warning',
      type,
      subject: `${questionId}:${txHash}:${logIndex}`,
      details: {
        questionId,
        previousAnswer: previousAnswer.toString(),
        answer: answer.toString(),
        evidenceUri,
        txHash,
        logIndex,
        blockNumber: blockNumber.toString(),
      },
      once: true,
    });
  }

  // 所有告警落库后才推进水位，崩溃重跑由各告警的事件身份去重。
  await db
    .insert(monitorCursor)
    .values({ chainId, blockNumber: cursorBlock })
    .onConflictDoUpdate({
      target: monitorCursor.chainId,
      set: {
        blockNumber: sql`greatest(${monitorCursor.blockNumber}, ${cursorBlock})`,
      },
    });
}

interface GovernanceCheck {
  type: string;
  level: Level;
  call: MonitorCall;
  assess(value: unknown): Record<string, unknown> | undefined;
}

function addressCheck(
  type: string,
  call: MonitorCall,
  expected: readonly Address[],
  level: Level = 'critical',
): GovernanceCheck {
  return {
    type,
    call,
    level,
    assess: (value) =>
      expected.some((address) => sameAddress(value, address))
        ? undefined
        : { observed: value, expected },
  };
}

function sameAddress(value: unknown, expected: Address): boolean {
  return (
    typeof value === 'string' && value.toLowerCase() === expected.toLowerCase()
  );
}

export async function checkGovernanceState({
  deployment,
  wallet,
  rpc,
  blockNumber,
  minimumWalletBalance,
  report,
}: {
  deployment: MonitorDeployment;
  wallet: Address;
  rpc: MonitorRpc;
  blockNumber?: bigint;
  minimumWalletBalance: bigint;
  report: AlertSink;
}) {
  const {
    controller,
    router,
    adaptor,
    badge,
    controllerProxyAdmin,
    routerProxyAdmin,
  } = deployment.addresses;
  const {
    badgeSigner,
    highPriv,
    deployer,
    collateral,
    integrator,
    minBuy,
    maxBuy,
    maxPerMarket,
    integratorFeeBps,
  } = deployment.config;
  const configuredSigner = process.env.MONITOR_EXPECTED_BADGE_SIGNER;
  if (configuredSigner !== undefined && !isAddress(configuredSigner))
    throw new RangeError('MONITOR_EXPECTED_BADGE_SIGNER 地址无效');

  const expectedSigner =
    configuredSigner ??
    addressFromKey(process.env.BADGE_SIGNER_PRIVATE_KEY) ??
    badgeSigner;

  const checks: GovernanceCheck[] = [
    {
      level: 'warning',
      type: 'governance-paused-state',
      call: {
        address: controller,
        abi: ftControllerV2Abi,
        functionName: 'isPaused',
      },
      assess: (paused) =>
        paused === true
          ? { message: 'Controller 当前处于暂停状态' }
          : undefined,
    },
    addressCheck(
      'governance-router-state',
      { address: controller, abi: ftControllerV2Abi, functionName: 'router' },
      [router],
    ),
    addressCheck(
      'governance-adaptor-state',
      { address: controller, abi: ftControllerV2Abi, functionName: 'adaptor' },
      [adaptor],
    ),
    addressCheck(
      'governance-signer-state',
      { address: badge, abi: kismetBadgeAbi, functionName: 'signer' },
      [expectedSigner],
    ),
    ...[controllerProxyAdmin, routerProxyAdmin].map((address) =>
      addressCheck(
        'governance-proxy-owner-state',
        { address, abi: ownerAbi, functionName: 'owner' },
        [highPriv],
      ),
    ),
    ...[controller, router, adaptor, badge].flatMap(
      (address): GovernanceCheck[] => [
        addressCheck(
          'governance-default-admin-state',
          { address, abi: commonAdminAbi, functionName: 'defaultAdmin' },
          [deployer, highPriv],
        ),
        {
          type: 'governance-pending-admin-state',
          level: 'warning',
          call: {
            address,
            abi: commonAdminAbi,
            functionName: 'pendingDefaultAdmin',
          },
          assess: (value) => {
            const [newAdmin, acceptSchedule] = value as readonly [
              Address,
              number | bigint,
            ];
            return Number(acceptSchedule) === 0
              ? undefined
              : {
                  newAdmin,
                  acceptSchedule: acceptSchedule.toString(),
                  expected: highPriv,
                  relinquishing: sameAddress(newAdmin, zeroAddress),
                };
          },
        },
      ],
    ),
    {
      type: 'governance-trade-limits-state',
      level: 'warning',
      call: {
        address: router,
        abi: kismetRouterAbi,
        functionName: 'tradeLimits',
      },
      assess: (value) => {
        const observed = (value as readonly (number | bigint)[]).map(String);
        const expected = [minBuy, maxBuy, maxPerMarket].map(String);
        return observed.every((limit, index) => limit === expected[index])
          ? undefined
          : { observed, expected };
      },
    },
    {
      type: 'governance-integrator-state',
      level: 'warning',
      call: {
        address: router,
        abi: kismetRouterAbi,
        functionName: 'integratorConfig',
      },
      assess: (value) => {
        const [account, bps] = value as readonly [Address, number];
        return sameAddress(account, integrator) &&
          Number(bps) === integratorFeeBps
          ? undefined
          : {
              observed: { account, bps: bps.toString() },
              expected: { account: integrator, bps: integratorFeeBps },
            };
      },
    },
    {
      type: 'hot-wallet-low-balance',
      level: 'warning',
      call: {
        address: collateral,
        abi: erc20Abi,
        functionName: 'balanceOf',
        args: [wallet],
      },
      assess: (value) => {
        const balance = value as bigint;
        return balance < minimumWalletBalance
          ? {
              balance: balance.toString(),
              threshold: minimumWalletBalance.toString(),
            }
          : undefined;
      },
    },
  ];

  const results =
    blockNumber === undefined
      ? []
      : await readSnapshot(
          rpc,
          blockNumber,
          checks.map(({ call }) => call),
          'governance-multicall',
        );
  const unknown: string[] = [];
  for (const [index, { call, type, level, assess }] of checks.entries()) {
    const reading = results[index];
    const subject =
      type === 'hot-wallet-low-balance'
        ? wallet.toLowerCase()
        : call.address.toLowerCase();
    if (reading?.status !== 'success') {
      unknown.push(`${subject}:${call.functionName}`);
      continue;
    }
    const details = assess(reading.result);
    if (details)
      await report({
        type,
        level,
        subject,
        details: { ...details, blockNumber: blockNumber?.toString() },
      });
  }
  if (unknown.length) {
    await report({
      level: 'warning',
      type: 'governance-rpc-unknown',
      subject: controller.toLowerCase(),
      details: {
        message: '链上治理或热钱包状态读取失败',
        blockNumber: blockNumber?.toString() ?? null,
        failedChecks: unknown,
      },
    });
  }
}
