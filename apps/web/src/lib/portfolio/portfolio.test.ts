import { describe, expect, it, vi } from 'vitest';
import { parseEther, type Address, type Hash } from 'viem';
import { createTradeExecutor, type TradeAction } from '../trade/executor';
import { makeClaimPlan, executeMarketClaim } from './claims';
import { inviteAction, UserApiError } from './user-api';
import { encodeTradeAction } from '../trade/external';
import { decodeFunctionData } from 'viem';
import { kismetBadgeAbi, kismetRouterAbi } from 'kismet-sdk';

const account = '0x0000000000000000000000000000000000000001' as Address;
const market = '0x0000000000000000000000000000000000000002' as Address;
const router = '0x0000000000000000000000000000000000000003' as Address;
const signature = '0xab' as const;
const hash = `0x${'01'.repeat(32)}` as Hash;
const outcomes = [1n, 2n, 4n].map((tokenId) => ({
  tokenId,
  balance: parseEther('1'),
  supply: parseEther('3'),
}));

describe('逐结果授权和领取', () => {
  it('正常领奖仅领取获胜 OT，落败 OT 无价值', () => {
    const plan = makeClaimPlan(1n, 1_000_001n, outcomes);
    expect(plan.outcomes.map(({ tokenId }) => tokenId)).toEqual([1n]);
    expect(plan.estimatedPayout).toBe(333_333n);
    expect(plan.losers).toEqual([2n, 4n]);
  });

  it('超时结算顺序等待三次授权，再对同一市场领奖', async () => {
    const calls: string[] = [];
    const send = async (action: TradeAction) => {
      calls.push(action.kind);
      if (action.kind === 'approveOutcome')
        calls.push(
          action.request.tokenId.toString(),
          action.request.amount.toString(),
        );
      return hash;
    };
    const executor = createTradeExecutor(send, async () => {
      calls.push('confirmed');
      return { transactionHash: hash, blockNumber: 50n };
    });
    const plan = makeClaimPlan(7n, 1_000_001n, outcomes);
    expect(plan.estimatedPayout).toBe(333_333n);
    await executeMarketClaim(
      executor,
      { account, market, router, key: 'timeout' },
      plan,
      async () => 0n,
      (stage, approval) => {
        if (stage.phase === 'awaitingApproval') calls.push(approval!.join('/'));
      },
    );
    expect(calls).toEqual([
      '1/3',
      'approveOutcome',
      '1',
      parseEther('1').toString(),
      'confirmed',
      '2/3',
      'approveOutcome',
      '2',
      parseEther('1').toString(),
      'confirmed',
      '3/3',
      'approveOutcome',
      '4',
      parseEther('1').toString(),
      'confirmed',
      'claim',
      'confirmed',
    ]);
  });

  it('恢复领奖时复用已有的足额授权', async () => {
    const send = vi.fn(async (_action: TradeAction) => hash);
    const executor = createTradeExecutor(send, async () => ({
      transactionHash: hash,
      blockNumber: 50n,
    }));
    await executeMarketClaim(
      executor,
      { account, market, router, key: 'retry' },
      makeClaimPlan(1n, 1n, outcomes),
      async () => parseEther('1'),
      () => {},
    );
    expect(send).toHaveBeenCalledTimes(1);
    const tx = encodeTradeAction(send.mock.calls[0]![0]);
    expect(decodeFunctionData({ abi: kismetRouterAbi, data: tx.data })).toEqual(
      { functionName: 'claimAllSimple', args: [market, account] },
    );
  });

  it('徽章使用服务端签名，通过统一执行器领取', async () => {
    const executor = createTradeExecutor(
      async (action) => {
        const tx = encodeTradeAction(action);
        expect(tx.to).toBe(market);
        expect(
          decodeFunctionData({ abi: kismetBadgeAbi, data: tx.data }),
        ).toEqual({ functionName: 'claim', args: [1n, 200n, signature] });
        return hash;
      },
      async () => ({ transactionHash: hash, blockNumber: 50n }),
    );
    await expect(
      executor.claimBadge(
        {
          key: 'badge',
          account,
          badge: market,
          badgeType: 1n,
          expiry: 200n,
          signature,
        },
        () => {},
      ),
    ).resolves.toMatchObject({ transactionHash: hash });
  });
});

describe('邀请签名', () => {
  it('原样签名一次，409 索引滞后退避后以同一签名重试', async () => {
    const message = 'Kismet \n  original message\n';
    const sign = vi.fn(async () => signature);
    const waiting = vi.fn();
    const sleep = vi.fn(async (_delay: number) => {});
    const nonce = 'ab'.repeat(16);
    const submit = vi
      .fn()
      .mockRejectedValueOnce(new UserApiError(409, 'index_lag'))
      .mockResolvedValueOnce({
        code: 'example7',
        inviter: market,
        bindingBlock: '2',
      });
    const post = vi.fn(async (name: string, body: unknown) =>
      name === 'requestNonce'
        ? {
            message,
            nonce,
            chainId: 5042002,
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
          }
        : submit(body),
    );
    await inviteAction(
      { address: account, purpose: 'invite_bind', code: 'example7' },
      sign,
      { post, waiting, sleep },
    );
    expect(sign.mock.calls).toEqual([[message, 5042002, nonce]]);
    expect(waiting).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledWith(1000);
    expect(submit.mock.calls).toEqual(
      Array(2).fill([
        {
          address: account,
          chainId: 5042002,
          code: 'example7',
          nonce,
          signature,
        },
      ]),
    );
  });

  it('有成交记录时保留明确拒绝原因，且不重试', async () => {
    const failure = new UserApiError(409, 'invitee_has_traded');
    const post = vi
      .fn()
      .mockResolvedValueOnce({ message: 'original', chainId: 1 })
      .mockRejectedValueOnce(failure);
    await expect(
      inviteAction(
        { address: account, purpose: 'invite_bind', code: 'example7' },
        async () => signature,
        { post },
      ),
    ).rejects.toBe(failure);
    expect(post).toHaveBeenCalledTimes(2);
  });
});
