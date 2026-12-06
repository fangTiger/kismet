// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {FTMarketV2} from "@ft/src/FTMarketV2.sol";
import {Errors} from "@ft/lib/Errors.sol";
import {KismetFixture} from "../utils/KismetFixture.sol";

contract KismetTradingTest is KismetFixture {
    uint256 private constant COMPARISON_OT = 10_000 ether;
    uint256 private constant LARGE_BUY_BUDGET = 450e6;
    FTMarketV2 private market;

    function setUp() public override {
        super.setUp();
        market = _openMarket(usdc, "Kismet trading", DEFAULT_SEED);
        _fundTrader(usdc, market, alice);
    }

    function test_EqualBuysDoNotLowerCostOrMarginalPrice() public {
        uint256 priceBefore = curve.calMarginalPrice(address(market), YES);
        uint256 firstPaid = _buyComparisonOt();
        uint256 priceAfterFirst = curve.calMarginalPrice(address(market), YES);
        uint256 secondPaid = _buyComparisonOt();

        assertGt(firstPaid, 0);
        assertGe(secondPaid, firstPaid);
        assertGe(priceAfterFirst, priceBefore);
        assertGe(curve.calMarginalPrice(address(market), YES), priceAfterFirst);
        assertEq(market.balanceOf(alice, YES), 2 * COMPARISON_OT);
    }

    function test_LargeBuysWithinLimitsStrictlyRaisePriceAndEqualOrderCost() public {
        address carol = makeAddr("carol");
        _fundTrader(usdc, market, bob);
        _fundTrader(usdc, market, carol);
        uint256 paidBefore = _buyComparisonOt();
        uint256 priceBefore = curve.calMarginalPrice(address(market), YES);
        (uint256 minBuy, uint256 maxBuy, uint256 maxPerMarket) = kismetRouter.tradeLimits();

        for (uint256 i; i < 4; ++i) {
            _buyLargeWithinLimits(bob, minBuy, maxBuy);
            _buyLargeWithinLimits(carol, minBuy, maxBuy);
        }
        assertLe(kismetRouter.cumulativePaid(bob, address(market)), maxPerMarket);
        assertLe(kismetRouter.cumulativePaid(carol, address(market)), maxPerMarket);
        assertGt(curve.calMarginalPrice(address(market), YES), priceBefore);
        assertGt(_buyComparisonOt(), paidBefore);
        assertLe(kismetRouter.cumulativePaid(alice, address(market)), maxPerMarket);
    }

    function test_BuyExactOtRejectsOffTick() public {
        uint256 offTick = curve.tick() + 1;
        vm.expectRevert(Errors.RouterStaticCallFailed.selector);
        _buyOt(market, alice, YES, offTick, 500e6);
        assertEq(market.balanceOf(alice, YES), 0);
    }

    function test_SellExactOtRejectsOffTick() public {
        _buyComparisonOt();
        uint256 offTick = curve.tick() + 1;
        vm.expectRevert(Errors.RouterStaticCallFailed.selector);
        _sellOt(market, alice, YES, offTick, 1);
        assertEq(market.balanceOf(alice, YES), COMPARISON_OT);
    }

    function test_BuyExactOtRejectsAtDeadline() public {
        vm.warp(controller.getOutcomeEnd(market.questionId()));
        vm.expectRevert(Errors.MarketEnded.selector);
        _buyOt(market, alice, YES, COMPARISON_OT, 500e6);
    }

    function test_ClaimAllSimpleReturnsZeroWithoutPositions() public {
        uint256 deadline = controller.getOutcomeEnd(market.questionId());
        vm.warp(deadline);
        _resolve(market, YES);
        vm.warp(deadline + DISPUTE_WINDOW);
        _finalise(market, YES);
        uint256 poolBefore = market.totalMarketCap();
        address noPositions = makeAddr("no positions");

        vm.prank(noPositions);
        assertEq(kismetRouter.claimAllSimple(address(market), noPositions), 0);
        assertEq(market.totalMarketCap(), poolBefore);
    }

    function _buyComparisonOt() private returns (uint256) {
        uint256 balanceBefore = usdc.balanceOf(alice);
        _buyOt(market, alice, YES, COMPARISON_OT, 500e6);
        return balanceBefore - usdc.balanceOf(alice);
    }

    function _buyLargeWithinLimits(address trader, uint256 minBuy, uint256 maxBuy) private {
        uint256 paidBefore = kismetRouter.cumulativePaid(trader, address(market));
        _buyWithCollateral(market, trader, YES, LARGE_BUY_BUDGET, 1, "");
        uint256 paid = kismetRouter.cumulativePaid(trader, address(market)) - paidBefore;
        assertGe(paid, minBuy);
        assertGe(paid, LARGE_BUY_BUDGET - 1e6);
        assertLe(paid, maxBuy);
    }
}
