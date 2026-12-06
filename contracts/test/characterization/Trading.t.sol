// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {FTMarketV2} from "@ft/src/FTMarketV2.sol";
import {Errors} from "@ft/lib/Errors.sol";
import {V2Fixture} from "../utils/V2Fixture.sol";

contract TradingCharacterizationTest is V2Fixture {
    FTMarketV2 private market;

    function setUp() public override {
        super.setUp();
        market = _openMarket(usdc, "Trading baseline", DEFAULT_SEED);
        _fundTrader(usdc, market, alice);
        _fundTrader(usdc, market, bob);
    }

    function test_Mint_PriceIncreasesWithSupply() public {
        uint256 marginalBefore = curve.calMarginalPrice(address(market), YES);
        uint256 balanceBefore = usdc.balanceOf(alice);
        _buyOt(market, alice, YES, 100 ether, type(uint256).max);
        uint256 balanceAfterFirst = usdc.balanceOf(alice);
        uint256 firstCost = balanceBefore - balanceAfterFirst;
        uint256 marginalAfterFirst = curve.calMarginalPrice(address(market), YES);

        _buyOt(market, alice, YES, 100 ether, type(uint256).max);
        uint256 secondCost = balanceAfterFirst - usdc.balanceOf(alice);
        assertGt(firstCost, 0);
        assertGe(secondCost, firstCost);
        assertGe(marginalAfterFirst, marginalBefore);
        assertEq(market.balanceOf(alice, YES), 200 ether);

        uint256 marginalBeforeLargeBuy = curve.calMarginalPrice(address(market), YES);
        _buyOt(market, bob, YES, 20_000 ether, type(uint256).max);
        uint256 marginalAfterLargeBuy = curve.calMarginalPrice(address(market), YES);
        uint256 balanceBeforeThird = usdc.balanceOf(alice);
        _buyOt(market, alice, YES, 100 ether, type(uint256).max);
        assertGt(marginalAfterLargeBuy, marginalBeforeLargeBuy);
        assertGt(balanceBeforeThird - usdc.balanceOf(alice), secondCost);
        assertEq(market.balanceOf(alice, YES), 300 ether);
    }

    function test_Mint_RevertsOffTick() public {
        uint256 badAmount = curve.tick() + 1;
        vm.expectRevert(abi.encodeWithSelector(Errors.CurveOtDeltaNotOnTick.selector, badAmount, curve.tick()));
        curve.calMintCostByOtDelta(address(market), YES, badAmount, "");

        // Router 将定价静态调用的错误转换为统一错误。
        vm.expectRevert(Errors.RouterStaticCallFailed.selector);
        _buyOt(market, alice, YES, badAmount, type(uint256).max);
        assertEq(market.balanceOf(alice, YES), 0);
    }

    function test_Redeem_RevertsOffTick() public {
        _buyOt(market, alice, YES, 100 ether, type(uint256).max);
        uint256 tick = curve.tick();
        uint256 badAmount = tick + 1;
        vm.expectRevert(abi.encodeWithSelector(Errors.CurveOtDeltaNotOnTick.selector, badAmount, tick));
        _sellOt(market, alice, YES, badAmount, 0);
        assertEq(market.balanceOf(alice, YES), 100 ether);
    }

    function test_Mint_RevertsAtMarketDeadline() public {
        vm.warp(controller.getOutcomeEnd(market.questionId()));
        vm.expectRevert(Errors.MarketEnded.selector);
        _buyOt(market, alice, YES, 100 ether, type(uint256).max);
    }
}
