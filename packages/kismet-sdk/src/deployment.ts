import { isAddress, isHash, type Address, type Hash } from 'viem';
import { ARC_TESTNET_CHAIN_ID } from './chain.js';
import { deployments } from './generated/deployments.js';

export type DeploymentName = keyof typeof deployments;
export type Widen<T> = T extends Address
  ? Address
  : T extends number
    ? number
    : T extends bigint
      ? bigint
      : T extends object
        ? { [Key in keyof T]: Widen<T[Key]> }
        : T;
export type Deployment = Widen<typeof deployments.drill>;
type Environment = Readonly<Record<string, string | undefined>>;

function isLoopbackRpc(value: string) {
  const url = new URL(value);
  return (
    url.protocol === 'http:' &&
    !url.username &&
    !url.password &&
    ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  );
}

export function assertLocalDeploymentRpc(env: Environment) {
  const primary = env.ARC_RPC_URL || env.ARC_TESTNET_RPC_URL;
  const backup = env.ARC_RPC_FALLBACK_URL || env.ARC_TESTNET_FALLBACK_RPC_URL;
  if (
    env.VERCEL ||
    env.VERCEL_ENV ||
    !primary ||
    !isLoopbackRpc(primary) ||
    (backup && !isLoopbackRpc(backup))
  )
    throw new Error('本地部署只允许在非托管环境使用回环 RPC');
}

function localDeployment(env: Environment): Deployment {
  assertLocalDeploymentRpc(env);
  const manifest = JSON.parse(env.KISMET_LOCAL_DEPLOYMENT ?? '{}');
  const invalid = () => new Error('本地部署记录无效');
  const uint = (value: unknown) =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
  const exact = (value: unknown) => {
    if (typeof value !== 'string' || !/^\d+$/.test(value)) throw invalid();
    return BigInt(value);
  };
  const address = (value: unknown) =>
    typeof value === 'string' && isAddress(value);
  if (
    manifest?.chainId !== ARC_TESTNET_CHAIN_ID ||
    !uint(manifest.startBlock) ||
    !uint(manifest.blockNumber) ||
    manifest.startBlock > manifest.blockNumber ||
    typeof manifest.marketCreationCodeHash !== 'string' ||
    !isHash(manifest.marketCreationCodeHash)
  )
    throw invalid();

  const template = deployments.drill;
  const addresses = Object.fromEntries(
    Object.keys(template.addresses).map((key) => {
      const value = manifest.addresses?.[key];
      if (!address(value)) throw invalid();
      return [key, value];
    }),
  ) as Deployment['addresses'];
  const config = Object.fromEntries(
    Object.entries(template.config).map(([key, expected]) => {
      const value = manifest.config?.[key];
      if (typeof expected === 'bigint') return [key, exact(value)];
      if (typeof expected === 'object') {
        if (!Array.isArray(value) || value.length !== expected.length)
          throw invalid();
        return [key, value.map(exact)];
      }
      if (!(typeof expected === 'number' ? uint(value) : address(value)))
        throw invalid();
      return [key, value];
    }),
  ) as Deployment['config'];
  return {
    chainId: ARC_TESTNET_CHAIN_ID,
    addresses,
    config,
    marketCreationCodeHash: manifest.marketCreationCodeHash as Hash,
    startBlock: manifest.startBlock,
    blockNumber: manifest.blockNumber,
  };
}

export function getDeployment<Name extends DeploymentName>(
  name: Name,
): (typeof deployments)[Name] {
  return deployments[name];
}

export function getDeploymentFromEnv(
  env: Environment = typeof process === 'undefined' ? {} : process.env,
): Deployment {
  const name = env.KISMET_DEPLOYMENT ?? 'release';
  if (name === 'local') return localDeployment(env);
  if (name !== 'release' && name !== 'drill') {
    throw new RangeError('KISMET_DEPLOYMENT 必须为 release、drill 或 local');
  }
  return getDeployment(name);
}
