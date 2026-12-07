import { expect, it } from 'vitest';
import { ftLensV2Abi, ftMarketV2Abi } from 'kismet-sdk';
import { createPublicClient, createWalletClient, erc20Abi, http } from 'viem';
import { foundry } from 'viem/chains';
import {
  claimPayout,
  executeMarketClaim,
  makeClaimPlan,
} from '../src/lib/portfolio/claims';
import { createTradeExecutor } from '../src/lib/trade/executor';
import { encodeTradeAction } from '../src/lib/trade/external';
import { createAnvilFixture } from './anvil-fixture';

it(
  '真实合约正常与超时领奖只销毁获胜 OT，依次授权并核对实际到账',
  { timeout: 60_000 },
  async () => {
    const fixture = await createAnvilFixture({ portfolioClaims: true });
    try {
      const { trader, deployment, rpcUrl, portfolio } = fixture;
      if (!portfolio) throw new Error('领奖测试市场未创建');
      const { lens, router } = deployment.addresses;
      const transport = http(rpcUrl);
      const client = createPublicClient({ chain: foundry, transport });
      const wallet = createWalletClient({ chain: foundry, transport });
      const usdcBalance = () =>
        client.readContract({
          address: deployment.config.collateral,
          abi: erc20Abi,
          functionName: 'balanceOf',
          args: [trader],
        });

      for (const { market, winners, losers } of [
        { market: portfolio.normal, winners: [1n], losers: [2n] },
        { market: portfolio.timeout, winners: [1n, 2n, 4n], losers: [] },
      ]) {
        const read = () =>
          client.readContract({
            address: lens,
            abi: ftLensV2Abi,
            functionName: 'getUserState',
            args: [market, trader],
          });
        const { state, ots } = await read();
        const plan = makeClaimPlan(
          state.answer,
          state.totalMarketCap,
          ots.map(({ tokenId, supply, otHolding }) => ({
            tokenId,
            supply,
            balance: otHolding,
          })),
        );
        expect(plan.outcomes.map(({ tokenId }) => tokenId)).toEqual(winners);
        expect(plan.losers).toEqual(losers);
        const before = await usdcBalance();
        const actions: string[] = [];
        const executor = createTradeExecutor(
          async (action) => {
            actions.push(action.kind);
            return wallet.sendTransaction({
              ...encodeTradeAction(action),
              account: trader,
            });
          },
          async (hash) => {
            const receipt = await client.waitForTransactionReceipt({ hash });
            expect(receipt.status).toBe('success');
            return receipt;
          },
        );
        const receipt = await executeMarketClaim(
          executor,
          { key: market, account: trader, market, router },
          plan,
          (tokenId) =>
            client.readContract({
              address: market,
              abi: ftMarketV2Abi,
              functionName: 'allowance',
              args: [trader, router, tokenId],
            }),
          () => {},
        );
        expect(actions).toEqual([
          ...winners.map(() => 'approveOutcome'),
          'claim',
        ]);
        expect(receipt).toBeDefined();
        expect(claimPayout(receipt!, market, trader)).toBe(
          plan.estimatedPayout,
        );
        expect((await usdcBalance()) - before).toBe(plan.estimatedPayout);
        const after = await read();
        for (const position of after.ots) {
          expect(position.otHolding).toBe(
            losers.includes(position.tokenId)
              ? ots.find(({ tokenId }) => tokenId === position.tokenId)!
                  .otHolding
              : 0n,
          );
        }
      }
    } finally {
      await fixture.stop();
    }
  },
);
