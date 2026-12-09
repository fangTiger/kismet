import { isAddress, isHash, zeroAddress, type Address, type Hash } from 'viem';
import { ARC_TESTNET_CHAIN_ID } from './chain.js';
import { assertLocalDeploymentRpc, type Widen } from './deployment.js';
import { blitzDeployment } from './generated/blitz-deployment.js';

export { blitzDeployment };

export type BlitzDeployment = Widen<typeof blitzDeployment>;
type Environment = Readonly<Record<string, string | undefined>>;

export function getBlitzDeploymentFromEnv(
  env: Environment = typeof process === 'undefined' ? {} : process.env,
): BlitzDeployment | undefined {
  const name = env.KISMET_DEPLOYMENT ?? 'release';
  if (name === 'release' || name === 'drill') return blitzDeployment;
  if (name !== 'local')
    throw new RangeError('KISMET_DEPLOYMENT 必须为 release、drill 或 local');
  const raw = env.KISMET_LOCAL_BLITZ_DEPLOYMENT;
  if (!raw) return undefined;
  assertLocalDeploymentRpc(env);
  const invalid = () => new Error('本地 Blitz 部署记录无效');
  const manifest = JSON.parse(
    raw,
    (key, value, context?: { source: string }) =>
      (key === 'priceUpperBound' || key === 'pricePrecision') &&
      typeof value === 'number' &&
      /^\d+$/.test(context?.source ?? '')
        ? context?.source
        : value,
  );
  const uint = (value: unknown) =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
  const hash = (value: unknown): value is Hash =>
    typeof value === 'string' && isHash(value);
  const address = (value: unknown): value is Address =>
    typeof value === 'string' && isAddress(value) && value !== zeroAddress;
  if (
    manifest?.chainId !== ARC_TESTNET_CHAIN_ID ||
    !uint(manifest.startBlock) ||
    !hash(manifest.deploymentTx) ||
    !address(manifest.addresses?.blitz)
  )
    throw invalid();

  const config = Object.fromEntries(
    Object.entries(blitzDeployment.config).map(([key, expected]) => {
      const value: unknown = manifest.config?.[key];
      if (typeof expected === 'bigint') {
        if (typeof value !== 'string' || !/^\d{1,39}$/.test(value))
          throw invalid();
        return [key, BigInt(value)];
      }
      if (typeof expected === 'object') {
        if (
          !Array.isArray(value) ||
          value.length !== expected.length ||
          !value.every(
            (asset, index) =>
              hash(asset) && asset.toLowerCase() === expected[index],
          )
        )
          throw invalid();
        return [key, value];
      }
      if (!(typeof expected === 'number' ? uint(value) : address(value)))
        throw invalid();
      return [key, value];
    }),
  ) as BlitzDeployment['config'];
  if (
    config.genesis % 60 !== 0 ||
    config.period !== 60 ||
    config.bettingBuffer !== 2 ||
    config.timeout !== 21_600 ||
    config.settleMinDelay < 10 ||
    config.settleMinDelay >= config.timeout ||
    config.claimDelay < config.settleMinDelay ||
    config.claimDelay > 86_400 ||
    config.pricePrecision !== 100_000_000n ||
    config.priceUpperBound < config.pricePrecision ||
    config.priceUpperBound >= 2n ** 128n
  )
    throw invalid();
  return {
    chainId: manifest.chainId,
    addresses: { blitz: manifest.addresses.blitz },
    config,
    startBlock: manifest.startBlock,
    deploymentTx: manifest.deploymentTx,
  };
}

type RoundClock = Pick<BlitzDeployment['config'], 'genesis' | 'period'>;
const maxUint64 = (1n << 64n) - 1n;

export function blitzRoundTimes(clock: RoundClock, roundId: bigint) {
  const period = BigInt(clock.period);
  const open = BigInt(clock.genesis) + roundId * period;
  const lock = open + period;
  const close = lock + period;
  if (roundId < 0n || close > maxUint64)
    throw new RangeError('Blitz 轮次超出范围');
  return { open, lock, close };
}

export function blitzBoundaryRounds(clock: RoundClock, t: bigint) {
  const period = BigInt(clock.period);
  const offset = t - BigInt(clock.genesis) - period;
  if (t > maxUint64 || offset < 0n || offset % period !== 0n)
    throw new RangeError('Blitz 边界时间无效');
  const lockRound = offset / period;
  return { lockRound, closeRound: lockRound > 0n ? lockRound - 1n : undefined };
}

export function blitzDomain(chainId: number, verifyingContract: Address) {
  return {
    name: 'KismetBlitz',
    version: '1',
    chainId,
    verifyingContract,
  } as const;
}

export const blitzTypes = {
  Snapshot: [
    { name: 't', type: 'uint64' },
    { name: 'prices', type: 'uint256[3]' },
    { name: 'evidenceHash', type: 'bytes32' },
  ],
  VoidSnapshot: [
    { name: 't', type: 'uint64' },
    { name: 'evidenceHash', type: 'bytes32' },
  ],
} as const;

type Domain = Pick<
  ReturnType<typeof blitzDomain>,
  'chainId' | 'verifyingContract'
>;
export type BlitzVoidSnapshot = { t: bigint; evidenceHash: Hash };
export type BlitzSnapshot = BlitzVoidSnapshot & {
  prices: readonly [bigint, bigint, bigint];
};

export function snapshotTypedData(domain: Domain, message: BlitzSnapshot) {
  return {
    domain: blitzDomain(domain.chainId, domain.verifyingContract),
    types: blitzTypes,
    primaryType: 'Snapshot',
    message,
  } as const;
}

export function voidSnapshotTypedData(
  domain: Domain,
  message: BlitzVoidSnapshot,
) {
  return {
    domain: blitzDomain(domain.chainId, domain.verifyingContract),
    types: blitzTypes,
    primaryType: 'VoidSnapshot',
    message,
  } as const;
}
