// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {FTMarketV2} from "@ft/src/FTMarketV2.sol";
import {Errors} from "@ft/lib/Errors.sol";
import {MockCollateral} from "../utils/MockCollateral.sol";
import {V2Fixture} from "../utils/V2Fixture.sol";

contract PrecisionCharacterizationTest is V2Fixture {
    // 一个 USDC 最小单位换算为 18 位抵押品的最小单位。
    uint256 private constant SCALE = 1e12;

    FTMarketV2 private market6;
    FTMarketV2 private market18;

    struct CashFlow {
        uint256 trader;
        uint256 treasury;
        uint256 integration;
        uint256 pool;
    }

    function setUp() public override {
        super.setUp();
        market6 = _openMarket(usdc, "Collateral precision baseline", DEFAULT_SEED);
        market18 = _openMarket(collateral18, "Collateral precision baseline", DEFAULT_SEED);
        _fundTrader(usdc, market6, alice);
        _fundTrader(collateral18, market18, alice);
    }

    function testFuzz_Trade_OnlyCollateralRoundingDiffers(uint256[5] memory input) public {
        uint256 tick = curve.tick();
        uint256 firstBuy = bound(input[0], 1000, 1_000_000);
        uint256 secondBuy = bound(input[1], 1000, 1_000_000);
        uint256 otherBuy = bound(input[2], 1000, 1_000_000);
        uint256 firstSell = bound(input[3], 1, firstBuy + secondBuy);
        uint256 otherSell = bound(input[4], 1, otherBuy);
        uint256 start = market6.timestampStart();

        // 两个市场共享题目和时间，按相同的 tick 数执行同一序列。
        assertEq(market6.questionId(), market18.questionId());
        assertEq(start, market18.timestampStart());
        uint256 pool6 = market6.totalMarketCap() * SCALE;
        uint256 pool18 = market18.totalMarketCap();
        assertGe(pool6, pool18);
        assertLt(pool6 - pool18, 4 * SCALE);

        _compareTrade(YES, firstBuy * tick, true);
        _compareTrade(NO, otherBuy * tick, true);
        vm.warp(start + MARKET_DURATION / 4);
        _compareTrade(YES, secondBuy * tick, true);
        _compareRedemption(YES, firstSell * tick);
        vm.warp(start + MARKET_DURATION * 3 / 4);
        _compareRedemption(NO, otherSell * tick);

        // 两个种子腿和至多五笔成交各有至多两次独立的抵押精度取整。
        pool6 = market6.totalMarketCap() * SCALE;
        pool18 = market18.totalMarketCap();
        assertGe(pool6, pool18);
        assertLt(pool6 - pool18, 14 * SCALE);
    }

    function _compareRedemption(uint256 tokenId, uint256 amount) private {
        (uint256 proceeds6,) = curve.calRedeemValueByOtDelta(address(market6), tokenId, amount, "");
        if (proceeds6 != 0) {
            _compareTrade(tokenId, amount, false);
            return;
        }

        // 6 位市场拒绝该笔交易时，18 位市场也保留原仓位，以继续比较相同的成交序列。
        (uint256 proceeds18,) = curve.calRedeemValueByOtDelta(address(market18), tokenId, amount, "");
        assertLt(proceeds18, SCALE);
        uint256 balance = market6.balanceOf(alice, tokenId);
        uint256 supply = market6.totalSupply(tokenId);
        uint256 pool = market6.totalMarketCap();

        vm.expectRevert(Errors.MarketZeroRedemption.selector);
        _sellOt(market6, alice, tokenId, amount, 0);

        assertEq(market6.balanceOf(alice, tokenId), balance);
        assertEq(market6.totalSupply(tokenId), supply);
        assertEq(market6.totalMarketCap(), pool);
    }

    function _compareTrade(uint256 tokenId, uint256 amount, bool isMint) private {
        CashFlow memory flow6 = _trade(usdc, market6, tokenId, amount, isMint);
        CashFlow memory flow18 = _trade(collateral18, market18, tokenId, amount, isMint);
        uint256 poolChange6 = flow6.pool * SCALE;

        if (isMint) {
            assertGe(poolChange6, flow18.pool, "mint pool credit");
            assertLt(poolChange6 - flow18.pool, 2 * SCALE);
            assertGe((flow6.trader - flow6.integration) * SCALE, flow18.trader - flow18.integration);
        } else {
            assertLe(poolChange6, flow18.pool, "redeem pool debit");
            assertLt(flow18.pool - poolChange6, 2 * SCALE);
            assertLe((flow6.trader + flow6.integration) * SCALE, flow18.trader + flow18.integration);
        }
        // 集成费按各自精度向下取整，用户净额只比较误差大小。
        assertApproxEqAbs(flow6.trader * SCALE, flow18.trader, 2 * SCALE);
        assertLe(flow6.treasury * SCALE, flow18.treasury);
        assertLt(flow18.treasury - flow6.treasury * SCALE, SCALE);
        assertApproxEqAbs(flow6.integration * SCALE, flow18.integration, 2 * SCALE);
        assertEq(market6.balanceOf(alice, tokenId), market18.balanceOf(alice, tokenId));
        assertEq(market6.totalSupply(tokenId), market18.totalSupply(tokenId));
    }

    function _trade(MockCollateral asset, FTMarketV2 market, uint256 tokenId, uint256 amount, bool isMint)
        private
        returns (CashFlow memory change)
    {
        CashFlow memory beforeTrade = _balances(asset, market);
        if (isMint) {
            _buyOt(market, alice, tokenId, amount, type(uint256).max);
        } else {
            _sellOt(market, alice, tokenId, amount, 0);
        }
        CashFlow memory afterTrade = _balances(asset, market);
        assertEq(asset.balanceOf(address(market)), afterTrade.pool);
        change.trader = isMint ? beforeTrade.trader - afterTrade.trader : afterTrade.trader - beforeTrade.trader;
        change.treasury = afterTrade.treasury - beforeTrade.treasury;
        change.integration = afterTrade.integration - beforeTrade.integration;
        change.pool = isMint ? afterTrade.pool - beforeTrade.pool : beforeTrade.pool - afterTrade.pool;
        if (isMint) {
            assertEq(change.trader, change.pool + change.treasury + change.integration);
        } else {
            assertEq(change.pool, change.trader + change.treasury + change.integration);
        }
    }

    function _balances(MockCollateral asset, FTMarketV2 market) private view returns (CashFlow memory) {
        return CashFlow(
            asset.balanceOf(alice), asset.balanceOf(treasury), asset.balanceOf(integrator), market.totalMarketCap()
        );
    }
}
