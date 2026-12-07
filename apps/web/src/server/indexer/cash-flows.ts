import type { Address } from 'viem';
import { lower, type RawEvent, type decodeMarket } from './events';

type MarketEvent = NonNullable<ReturnType<typeof decodeMarket>>;
type ExtractEvent<Name extends MarketEvent['eventName']> = Extract<
  MarketEvent,
  { eventName: Name }
>;
type CashAction =
  | {
      kind: 'mint';
      index: number;
      treasury: Address;
      args: ExtractEvent<'MintSwapV2'>['args'];
    }
  | {
      kind: 'redeem';
      index: number;
      treasury: Address;
      args: ExtractEvent<'RedeemSwapV2'>['args'];
    }
  | {
      kind: 'claim';
      index: number;
      treasury: Address;
      args: ExtractEvent<'ClaimPayout'>['args'];
    };
export interface CashTransfer {
  raw: RawEvent;
  from: Address;
  to: Address;
  amount: bigint;
  treasury: Address;
}

export interface MarketCash {
  actions: CashAction[];
  transfers: CashTransfer[];
}

export function matchAccountedTransfers(
  market: Address,
  controller: Address,
  { actions, transfers }: MarketCash,
) {
  const accounted = new Set<number>();
  const match = (
    amount: bigint,
    index: number,
    after: boolean,
    matchesAddress: (transfer: CashTransfer) => boolean,
  ) => {
    if (amount === 0n) return;
    const candidates = after ? transfers : [...transfers].reverse();
    const found = candidates.find(
      (transfer) =>
        transfer.amount === amount &&
        !accounted.has(transfer.raw.logIndex) &&
        (after
          ? transfer.raw.logIndex > index
          : transfer.raw.logIndex < index) &&
        matchesAddress(transfer),
    );
    if (found) accounted.add(found.raw.logIndex);
  };

  for (let i = 0; i < actions.length; i++) {
    const action = actions[i];
    const { index, treasury } = action;
    if (action.kind === 'mint') {
      if (lower(action.args.caller) === controller) {
        // 一次种子操作先转入全部结果所需资金，最后汇总支付协议费用。
        let last = action;
        let gross =
          action.args.collateralToPool + action.args.collateralToTreasury;
        let fee = action.args.collateralToTreasury;
        for (
          let next = actions[i + 1];
          next?.kind === 'mint' && lower(next.args.caller) === controller;
          next = actions[i + 1]
        ) {
          if (
            transfers.some(
              (t) => t.raw.logIndex > last.index && t.raw.logIndex < next.index,
            )
          )
            break;
          i++;
          last = next;
          gross += next.args.collateralToPool + next.args.collateralToTreasury;
          fee += next.args.collateralToTreasury;
        }
        match(gross, index, false, (t) => t.to === market);
        match(
          fee,
          last.index,
          true,
          (t) => t.from === market && t.to === treasury,
        );
      } else {
        const { caller, collateralToPool, collateralToTreasury } = action.args;
        match(
          collateralToPool + collateralToTreasury,
          index,
          false,
          (t) => t.from === lower(caller) && t.to === market,
        );
        match(
          collateralToTreasury,
          index,
          false,
          (t) => t.from === market && t.to === treasury,
        );
      }
    } else if (action.kind === 'redeem') {
      const { receiver, collateralFromPool, collateralToTreasury } =
        action.args;
      match(
        collateralToTreasury,
        index,
        false,
        (t) => t.from === market && t.to === treasury,
      );
      match(
        collateralFromPool - collateralToTreasury,
        index,
        false,
        (t) => t.from === market && t.to === lower(receiver),
      );
    } else {
      // 同一笔市场领奖先发出逐结果日志，最后一次支付给收款人。
      const receiver = lower(action.args.receiver);
      let last = action;
      let payout = action.args.payout;
      for (
        let next = actions[i + 1];
        next?.kind === 'claim' && lower(next.args.receiver) === receiver;
        next = actions[i + 1]
      ) {
        if (
          transfers.some(
            (t) => t.raw.logIndex > last.index && t.raw.logIndex < next.index,
          )
        )
          break;
        i++;
        last = next;
        payout += next.args.payout;
      }
      match(
        payout,
        last.index,
        true,
        (t) => t.from === market && t.to === receiver,
      );
    }
  }
  return accounted;
}
