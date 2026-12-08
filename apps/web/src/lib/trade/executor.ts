import type { Address, Hash, Hex, Log } from 'viem';
import { TradeFailure, tradeError, type TradeIssue } from './errors';
import { WalletNonceConflict } from './wallet-nonce';

export interface TradeRequest {
  key: string;
  account: Address;
  router: Address;
  market: Address;
  tokenId: bigint;
  amount: bigint;
  minimum: bigint;
}

export interface CollateralApproval extends TradeRequest {
  collateral: Address;
}

export type MarketClaimRequest = Pick<
  TradeRequest,
  'key' | 'account' | 'router' | 'market'
>;

export interface BadgeClaimRequest {
  key: string;
  account: Address;
  badge: Address;
  badgeType: bigint;
  expiry: bigint;
  signature: Hex;
}

export type TradeAction =
  | { kind: 'approveCollateral'; request: CollateralApproval }
  | { kind: 'approveOutcome' | 'buy' | 'sell'; request: TradeRequest }
  | { kind: 'claim'; request: MarketClaimRequest }
  | { kind: 'claimBadge'; request: BadgeClaimRequest };

export interface TradeReceipt {
  transactionHash: Hash;
  blockNumber: bigint;
  logs?: readonly Log[];
}

export type TradeStage =
  | { phase: 'awaitingApproval' | 'awaitingTrade' }
  | { phase: 'confirmingApproval' | 'confirmingTrade'; hash?: Hash }
  | { phase: 'success'; hash: Hash }
  | {
      phase: 'failure';
      issue: TradeIssue;
      hash?: Hash;
      recovery?: { account: Address; abandon: () => boolean };
    };

type Notify = (stage: TradeStage) => void;
type Execute<Request> = (
  request: Request,
  notify: Notify,
) => Promise<TradeReceipt>;

// Circle 可用相同接口把挑战与异步确认转换为这一组阶段。
export interface TradeExecutor {
  approveCollateral: Execute<CollateralApproval>;
  approveOutcome: Execute<TradeRequest>;
  buy: Execute<TradeRequest>;
  sell: Execute<TradeRequest>;
  claim: Execute<MarketClaimRequest>;
  claimBadge: Execute<BadgeClaimRequest>;
}

interface PendingTrade {
  action: TradeAction;
  hash?: Hash;
}

export interface ResumableTradeExecutor extends TradeExecutor {
  pendingConfirmation(account: Address): PendingTrade | undefined;
  resume(account: Address, notify: Notify): Promise<TradeReceipt>;
}

export function createTradeExecutor(
  send: (action: TradeAction, confirming: () => void) => Promise<Hash>,
  wait: (hash: Hash, action: TradeAction) => Promise<TradeReceipt>,
  retry?: (action: TradeAction, issue: TradeIssue) => boolean,
): ResumableTradeExecutor {
  const operations = new Map<string, Promise<TradeReceipt>>();
  const activeAccounts = new Set<string>();
  const pending = new Map<string, PendingTrade>();

  function pendingConfirmation(account: Address) {
    return pending.get(account.toLowerCase());
  }

  function execute(action: TradeAction, notify: Notify, saved?: PendingTrade) {
    const { key: businessKey, account } = action.request;
    const sender = account.toLowerCase();
    const key = `${sender}:${businessKey}`;
    const existing = operations.get(key);
    if (existing) return existing;
    if (activeAccounts.has(sender))
      return Promise.reject(new TradeFailure('busy'));
    if (!saved && pending.has(sender))
      return Promise.reject(new TradeFailure('receiptPending'));
    activeAccounts.add(sender);
    const approval =
      action.kind === 'approveCollateral' || action.kind === 'approveOutcome';
    const phase = approval ? 'confirmingApproval' : 'confirmingTrade';
    let hash = saved?.hash;
    const promise = Promise.resolve().then(async () => {
      try {
        if (!hash) {
          if (!saved) notify({ phase: approval ? 'awaitingApproval' : 'awaitingTrade' });
          hash = await send(action, () => notify({ phase }));
        }
        notify({
          phase,
          hash,
        });
        const receipt = await wait(hash, action);
        pending.delete(sender);
        notify({ phase: 'success', hash: receipt.transactionHash });
        return receipt;
      } catch (error) {
        const mapped = tradeError(error);
        const issue = hash && mapped === 'network' ? 'receiptPending' : mapped;
        if (issue === 'receiptPending' && (hash || retry)) {
          pending.set(sender, { action, hash });
          operations.delete(key);
        } else {
          pending.delete(sender);
          if (retry?.(action, issue)) operations.delete(key);
        }
        notify(error instanceof WalletNonceConflict
          ? {
              phase: 'failure',
              issue,
              recovery: {
                account,
                abandon: () => !activeAccounts.has(sender) && error.abandon(),
              },
            }
          : { phase: 'failure', issue, hash });
        if (issue !== mapped) throw new TradeFailure(issue);
        throw error;
      } finally {
        activeAccounts.delete(sender);
      }
    });
    operations.set(key, promise);
    // 只保留最近的业务键，回执轮询期间不会淘汰正在执行的操作。
    if (operations.size > 64) {
      const oldest = operations.keys().next().value;
      if (oldest !== undefined) operations.delete(oldest);
    }
    return promise;
  }

  return {
    pendingConfirmation,
    resume(account: Address, notify: Notify) {
      const saved = pendingConfirmation(account);
      if (!saved) throw new TradeFailure('busy');
      return execute(saved.action, notify, saved);
    },
    approveCollateral: (request, notify) =>
      execute({ kind: 'approveCollateral', request }, notify),
    approveOutcome: (request, notify) =>
      execute({ kind: 'approveOutcome', request }, notify),
    buy: (request, notify) => execute({ kind: 'buy', request }, notify),
    sell: (request, notify) => execute({ kind: 'sell', request }, notify),
    claim: (request, notify) => execute({ kind: 'claim', request }, notify),
    claimBadge: (request, notify) =>
      execute({ kind: 'claimBadge', request }, notify),
  };
}
