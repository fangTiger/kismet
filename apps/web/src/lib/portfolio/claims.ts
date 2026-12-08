import { ftMarketV2Abi, isWinner } from 'kismet-sdk';
import { isAddressEqual, parseEventLogs, type Address } from 'viem';
import type {
  MarketClaimRequest,
  TradeExecutor,
  TradeReceipt,
  TradeStage,
} from '../trade/executor';

type OutcomeBalance = { tokenId: bigint; balance: bigint; supply: bigint };

export function makeClaimPlan(
  answer: bigint,
  pool: bigint,
  outcomes: readonly OutcomeBalance[],
) {
  const winners = outcomes.filter(({ tokenId }) => isWinner(answer, tokenId));
  const winningSupply = winners.reduce((sum, { supply }) => sum + supply, 0n);
  const winningBalance = winners.reduce(
    (sum, { balance }) => sum + balance,
    0n,
  );
  return {
    outcomes: winners.filter(({ balance }) => balance > 0n),
    estimatedPayout:
      winningSupply === 0n ? 0n : (pool * winningBalance) / winningSupply,
    losers: outcomes
      .filter(
        ({ tokenId, balance }) => balance > 0n && !isWinner(answer, tokenId),
      )
      .map(({ tokenId }) => tokenId),
  };
}

export type ClaimPlan = ReturnType<typeof makeClaimPlan>;
export type ApprovalStep = [current: number, total: number];

export async function executeMarketClaim(
  executor: Pick<TradeExecutor, 'approveOutcome' | 'claim'>,
  request: MarketClaimRequest,
  plan: ClaimPlan,
  readAllowance: (tokenId: bigint) => Promise<bigint>,
  notify: (stage: TradeStage, approval?: ApprovalStep) => void,
  onApproval?: (receipt: TradeReceipt) => void,
) {
  if (!plan.outcomes.length) return;
  const allowances = await Promise.all(
    plan.outcomes.map(({ tokenId }) => readAllowance(tokenId)),
  );
  const needed = plan.outcomes.filter(
    ({ balance }, index) => allowances[index]! < balance,
  );
  for (const [index, { tokenId, balance }] of needed.entries()) {
    const receipt = await executor.approveOutcome(
      {
        ...request,
        key: `${request.key}/${tokenId}`,
        tokenId,
        amount: balance,
        minimum: 0n,
      },
      (stage) => notify(stage, [index + 1, needed.length]),
    );
    onApproval?.(receipt);
  }
  return executor.claim(request, notify);
}

export function claimPayout(
  receipt: TradeReceipt,
  market: Address,
  account: Address,
) {
  const events = parseEventLogs({
    abi: ftMarketV2Abi,
    eventName: 'ClaimPayout',
    logs: [...(receipt.logs ?? [])],
  });
  const matching = events.filter(
    ({ address, args }) =>
      isAddressEqual(address, market) && isAddressEqual(args.receiver, account),
  );
  return matching.length
    ? matching.reduce((sum, { args }) => sum + args.payout, 0n)
    : undefined;
}
