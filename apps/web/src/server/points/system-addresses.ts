import { and, eq, inArray, lte } from 'drizzle-orm';
import { getBlitzDeploymentFromEnv, type BlitzDeployment } from 'kismet-sdk';
import { isAddress, zeroAddress, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import type { Database } from '../db/client';
import { blitzEvents, governanceEvents, markets } from '../db/schema';
import { lower } from '../indexer/events';

export interface SystemAddressDeployment {
  chainId: number;
  addresses: Readonly<Record<string, Address>>;
  config: {
    treasury: Address;
    integrator: Address;
    hotWallet: Address;
    highPriv: Address;
    collateral: Address;
    deployer: Address;
  };
}

export async function readSystemAddresses(
  db: Database,
  deployment: SystemAddressDeployment,
  {
    wallet,
    blockNumber,
    blitz = getBlitzDeploymentFromEnv(),
  }: {
    wallet?: Address;
    blockNumber?: bigint;
    blitz?: BlitzDeployment;
  } = {},
): Promise<Set<Address>> {
  const { chainId, addresses, config } = deployment;
  const env = process.env;
  const privateKey = env.HOT_WALLET_PRIVATE_KEY;
  const configuredWallet =
    wallet ??
    (privateKey && /^0x[0-9a-f]{64}$/i.test(privateKey)
      ? privateKeyToAccount(privateKey as Hex).address
      : undefined);
  const extra = (env.XP_SYSTEM_ADDRESSES ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  const applicableBlitz = blitz?.chainId === chainId ? blitz : undefined;
  const candidates = [
    zeroAddress,
    ...Object.values(addresses),
    config.treasury,
    config.integrator,
    config.hotWallet,
    config.highPriv,
    config.collateral,
    config.deployer,
    configuredWallet,
    env.FINALISER_SAFE_ADDRESS,
    applicableBlitz?.addresses.blitz,
    applicableBlitz?.config.initialSigner,
    applicableBlitz?.config.guardian,
    applicableBlitz?.config.protocolTreasury,
    applicableBlitz?.config.integrator,
    ...extra,
  ];
  const systemAddresses = new Set<Address>();
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (!isAddress(candidate, { strict: false }))
      throw new Error('系统排除地址格式无效');
    systemAddresses.add(lower(candidate));
  }
  const [knownMarkets, changes, rotations] = await Promise.all([
    db
      .select({ address: markets.market })
      .from(markets)
      .where(eq(markets.chainId, chainId)),
    db
      .select({ name: governanceEvents.eventName, args: governanceEvents.args })
      .from(governanceEvents)
      .where(
        and(
          eq(governanceEvents.chainId, chainId),
          inArray(governanceEvents.eventName, [
            'RouterSet',
            'SetTreasury',
            'IntegratorConfigSet',
          ]),
          blockNumber === undefined
            ? undefined
            : lte(governanceEvents.blockNumber, blockNumber),
        ),
      ),
    applicableBlitz
      ? db
          .select({ args: blitzEvents.args })
          .from(blitzEvents)
          .where(
            and(
              eq(blitzEvents.chainId, chainId),
              eq(
                blitzEvents.verifyingContract,
                lower(applicableBlitz.addresses.blitz),
              ),
              eq(blitzEvents.eventName, 'SignerRotated'),
            ),
          )
      : [],
  ]);
  for (const { address } of knownMarkets) systemAddresses.add(address);
  for (const { name, args } of changes) {
    const key =
      name === 'RouterSet'
        ? 'newRouter'
        : name === 'SetTreasury'
          ? 'market'
          : 'integrator';
    const candidate = args[key];
    if (
      typeof candidate === 'string' &&
      isAddress(candidate, { strict: false })
    )
      systemAddresses.add(lower(candidate));
  }
  for (const { args } of rotations) {
    for (const candidate of [args.previousSigner, args.newSigner]) {
      if (
        typeof candidate === 'string' &&
        isAddress(candidate, { strict: false })
      )
        systemAddresses.add(lower(candidate));
    }
  }
  return systemAddresses;
}
