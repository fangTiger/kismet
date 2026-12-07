import {
  decodeEventLog,
  parseAbi,
  type Address,
  type Hash,
  type Hex,
} from 'viem';
import {
  ftControllerV2Abi,
  ftDisputeRegistryAbi,
  ftMarketV2Abi,
  kismetAdaptorAbi,
  kismetBadgeAbi,
  kismetRouterAbi,
  powerCurveParams,
} from 'kismet-sdk';

export const proxyAbi = parseAbi([
  'event Upgraded(address indexed implementation)',
  'event AdminChanged(address previousAdmin,address newAdmin)',
  'event OwnershipTransferred(address indexed previousOwner,address indexed newOwner)',
]);

export const transferAbi = parseAbi([
  'event Transfer(address indexed from,address indexed to,uint256 value)',
]);
export const marketCreated = ftControllerV2Abi.find(
  (item) => item.type === 'event' && item.name === 'CreateNewMarket',
)!;
export const routerSet = ftControllerV2Abi.find(
  (item) => item.type === 'event' && item.name === 'RouterSet',
)!;

export type CurveParams = Parameters<typeof powerCurveParams>[0];

export interface IndexDeployment {
  chainId: number;
  startBlock: number;
  addresses: {
    controller: Address;
    router: Address;
    adaptor: Address;
    badge: Address;
    disputeRegistry: Address;
    controllerProxyAdmin: Address;
    routerProxyAdmin: Address;
    controllerImplementation?: Address;
    routerImplementation?: Address;
    curve?: Address;
  };
  config: {
    collateral: Address;
    treasury: Address;
    curveParams: CurveParams;
    disputeWindow: number;
  };
}

export interface EventReference {
  chainId: number;
  blockNumber: bigint;
  blockTimestamp: bigint;
  transactionIndex: number;
  logIndex: number;
  txHash: Hash;
}

export interface RawEvent extends EventReference {
  address: Address;
  data: Hex;
  topics: readonly Hex[];
  marketPoolAfter: bigint | null;
  marketCall: 'skim' | 'claim' | null;
  collateralFromMarket: boolean;
  collateralToMarket: boolean;
}

export const lower = <T extends Hex>(value: T) => value.toLowerCase() as T;

export function eventReference(event: EventReference): EventReference {
  const {
    chainId,
    blockNumber,
    blockTimestamp,
    transactionIndex,
    logIndex,
    txHash,
  } = event;
  return {
    chainId,
    blockNumber,
    blockTimestamp,
    transactionIndex,
    logIndex,
    txHash,
  };
}

export function compareEvents(a: EventReference, b: EventReference) {
  if (a.blockNumber !== b.blockNumber)
    return a.blockNumber < b.blockNumber ? -1 : 1;
  return a.transactionIndex - b.transactionIndex || a.logIndex - b.logIndex;
}

const controllerAbi = [...ftControllerV2Abi, ...proxyAbi] as const;
const routerAbi = [...kismetRouterAbi, ...proxyAbi] as const;

type EncodedLog = Pick<RawEvent, 'data' | 'topics'>;

function decode<const Abi extends readonly unknown[]>(
  abi: Abi,
  raw: EncodedLog,
) {
  try {
    return decodeEventLog({
      abi,
      data: raw.data,
      topics: [...raw.topics] as [] | [Hex, ...Hex[]],
    });
  } catch (error) {
    // 未知签名仍保存为原始日志，受支持但损坏的事件必须中止该段。
    if (
      error instanceof Error &&
      [
        'AbiEventSignatureNotFoundError',
        'AbiEventSignatureEmptyTopicsError',
      ].includes(error.name)
    ) {
      return undefined;
    }
    throw error;
  }
}

export const decodeController = (raw: RawEvent) => decode(controllerAbi, raw);
export const decodeRouter = (raw: RawEvent) => decode(routerAbi, raw);
export const decodeMarket = (raw: RawEvent) => decode(ftMarketV2Abi, raw);
export const decodeAdaptor = (raw: RawEvent) => decode(kismetAdaptorAbi, raw);
export const decodeBadge = (raw: RawEvent) => decode(kismetBadgeAbi, raw);
export const decodeDispute = (raw: RawEvent) =>
  decode(ftDisputeRegistryAbi, raw);
export const decodeProxy = (raw: RawEvent) => decode(proxyAbi, raw);
export const decodeCollateral = (raw: EncodedLog) => decode(transferAbi, raw);

export function fixedAddresses(deployment: IndexDeployment) {
  const {
    controller,
    router,
    adaptor,
    badge,
    disputeRegistry,
    controllerProxyAdmin,
    routerProxyAdmin,
    controllerImplementation,
    routerImplementation,
  } = deployment.addresses;
  return [
    controller,
    router,
    adaptor,
    badge,
    disputeRegistry,
    controllerProxyAdmin,
    routerProxyAdmin,
    ...(controllerImplementation ? [controllerImplementation] : []),
    ...(routerImplementation ? [routerImplementation] : []),
  ].map(lower);
}
