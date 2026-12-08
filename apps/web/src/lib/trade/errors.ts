import { ftMarketV2Abi, kismetRouterAbi, powerCurveAbi } from 'kismet-sdk';
import { decodeErrorResult, isHex, parseAbi } from 'viem';

const abi = [
  ...kismetRouterAbi,
  ...ftMarketV2Abi,
  ...powerCurveAbi,
  ...parseAbi([
    'error ERC20InsufficientBalance(address sender, uint256 balance, uint256 needed)',
    'error ERC20InsufficientAllowance(address spender, uint256 allowance, uint256 needed)',
  ]),
] as const;

const contractErrors = {
  RouterSlippage: 'slippage',
  BuyBelowMinimum: 'belowMinimum',
  BuyAboveMaximum: 'aboveMaximum',
  MarketBuyLimitExceeded: 'marketLimit',
  MarketNotStarted: 'upcoming',
  MarketEnded: 'closed',
  MarketPaused: 'paused',
  RegistryPaused: 'paused',
  ERC20InsufficientBalance: 'balance',
  ERC6909InsufficientBalance: 'outcomeBalance',
  ERC20InsufficientAllowance: 'allowance',
  ERC6909InsufficientAllowance: 'allowance',
  CurveOtDeltaNotOnTick: 'belowTick',
  GuessTargetUnreachable: 'belowTick',
  RouterInvalidSwapAmount: 'belowTick',
  MarketZeroCostBasis: 'belowTick',
  MarketZeroRedemption: 'belowTick',
} as const;

export type TradeIssue =
  | (typeof contractErrors)[keyof typeof contractErrors]
  | 'gas'
  | 'rejected'
  | 'wrongChain'
  | 'network'
  | 'failed'
  | 'invalidAmount'
  | 'invalidSlippage'
  | 'unsupportedMarket'
  | 'walletChanged'
  | 'sendUnknown'
  | 'previousNonceConsumed'
  | 'receiptPending'
  | 'busy'
  | 'circleDenied'
  | 'circleCancelled'
  | 'challengeExpired'
  | 'circleSessionExpired'
  | 'termsDeclined'
  | 'termsUnavailable';

export class TradeFailure extends Error {
  constructor(readonly issue: TradeIssue) {
    super(issue);
  }
}

export function tradeError(error: unknown): TradeIssue {
  const seen = new Set<unknown>();
  const messages: string[] = [];
  let transient = false;
  while (typeof error === 'object' && error !== null && !seen.has(error)) {
    if (error instanceof TradeFailure) return error.issue;
    seen.add(error);
    const info = error as {
      cause?: unknown;
      code?: unknown;
      status?: unknown;
      name?: string;
      data?: unknown;
      message?: string;
      shortMessage?: string;
      details?: string;
    };
    if (Number(info.code) === 4001 || info.name === 'UserRejectedRequestError')
      return 'rejected';
    transient ||= [-32601, -32005, 429, 4200].includes(Number(info.code)) ||
      [429, 502, 503, 504].includes(Number(info.status));
    if (
      Number(info.code) === 4902 ||
      info.name === 'ChainMismatchError' ||
      info.name === 'ConnectorChainMismatchError'
    )
      return 'wrongChain';
    if (typeof info.data === 'string' && isHex(info.data)) {
      try {
        const { errorName } = decodeErrorResult({ abi, data: info.data });
        if (errorName in contractErrors)
          return contractErrors[errorName as keyof typeof contractErrors];
      } catch {
        // 钱包可能只提供可读消息。
      }
    } else if (
      info.data &&
      typeof info.data === 'object' &&
      'errorName' in info.data
    ) {
      const name = String(info.data.errorName);
      if (name in contractErrors)
        return contractErrors[name as keyof typeof contractErrors];
    }
    messages.push(
      [info.name, info.shortMessage, info.details, info.message]
        .filter(Boolean)
        .join(' '),
    );
    error = info.cause;
  }

  const message = messages.join(' ');
  for (const [name, issue] of Object.entries(contractErrors)) {
    if (message.includes(name)) return issue;
  }
  if (/user (?:denied|rejected)|request rejected/i.test(message))
    return 'rejected';
  if (
    /insufficient funds|InsufficientFundsError|gas required exceeds allowance/i.test(
      message,
    )
  )
    return 'gas';
  if (/transfer amount exceeds balance/i.test(message)) return 'balance';
  if (
    transient || /network|fetch|timed?\s*out|timeout|HttpRequestError|MethodNotFoundRpcError|LimitExceededRpcError|too many requests|rate.?limit|\b429\b|\b50[234]\b|\bECONN(?:RESET|REFUSED|ABORTED)\b/i.test(
      message,
    )
  )
    return 'network';
  return 'failed';
}
