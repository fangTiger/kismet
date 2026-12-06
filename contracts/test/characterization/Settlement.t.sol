// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {FTMarketV2} from "@ft/src/FTMarketV2.sol";
import {FTERC6909} from "@ft/src/FTERC6909.sol";
import {V2Fixture} from "../utils/V2Fixture.sol";

contract SettlementCharacterizationTest is V2Fixture {
    function test_Claim_RollingPayoutDistributesTenUnitsAsTwoTwoThreeThree() public {
        // 该种子在主网曲线参数下使两边各入池 5 个 USDC 最小单位。
        uint256 seed = 0.92 ether;
        uint256 share = seed / 4;
        FTMarketV2 market = _openMarket(usdc, "Ten collateral units", seed);
        address[4] memory holders = [alice, bob, makeAddr("carol"), makeAddr("dave")];

        vm.startPrank(treasury);
        for (uint256 i; i < holders.length; ++i) {
            assertTrue(market.transfer(holders[i], YES, share));
        }
        vm.stopPrank();
        _settle(market);

        assertEq(market.totalMarketCap(), 10);
        assertEq(market.totalSupply(YES), 4 * share);
        uint256[4] memory expected = [uint256(2), 2, 3, 3];
        for (uint256 i; i < holders.length; ++i) {
            uint256 poolBefore = market.totalMarketCap();
            uint256 supplyBefore = market.totalSupply(YES);
            uint256 balanceBefore = usdc.balanceOf(holders[i]);
            uint256 payout = _claim(market, holders[i], YES, share);

            assertEq(payout, poolBefore * share / supplyBefore);
            assertEq(payout, expected[i]);
            assertEq(usdc.balanceOf(holders[i]) - balanceBefore, payout);
            assertEq(market.balanceOf(holders[i], YES), 0);
            assertEq(market.totalSupply(YES), supplyBefore - share);
            assertEq(market.totalMarketCap(), poolBefore - payout);
            if (i == holders.length - 1) assertEq(payout, poolBefore);
        }
        assertEq(market.totalMarketCap(), 0);
        assertEq(usdc.balanceOf(address(market)), 0);
    }

    function test_Claim_LosingOtBurnsForZero() public {
        FTMarketV2 market = _openMarket(usdc, "Losing OT", DEFAULT_SEED);
        _fundTrader(usdc, market, alice);
        _buyOt(market, alice, NO, 100 ether, type(uint256).max);
        _settle(market);

        uint256 poolBefore = market.totalMarketCap();
        uint256 balanceBefore = usdc.balanceOf(alice);
        assertEq(_claim(market, alice, NO, 100 ether), 0);
        assertEq(usdc.balanceOf(alice), balanceBefore);
        assertEq(market.balanceOf(alice, NO), 0);
        assertEq(market.totalMarketCap(), poolBefore);
    }

    function test_Claim_RevertsWhenSameWinningOtIsClaimedTwice() public {
        FTMarketV2 market = _openMarket(usdc, "No duplicate claim", DEFAULT_SEED);
        _fundTrader(usdc, market, alice);
        _buyOt(market, alice, YES, 100 ether, type(uint256).max);
        _settle(market);

        assertGt(_claim(market, alice, YES, 100 ether), 0);
        vm.expectRevert(abi.encodeWithSelector(FTERC6909.ERC6909InsufficientBalance.selector, alice, 0, 100 ether, YES));
        _claim(market, alice, YES, 100 ether);
    }

    function test_Claim_NoWinningSupplySendsPoolToTreasury() public {
        FTMarketV2 market = _openMarket(usdc, "No winning supply", DEFAULT_SEED);
        _fundTrader(usdc, market, treasury);
        _fundTrader(usdc, market, alice);
        _buyOt(market, alice, NO, 100 ether, type(uint256).max);
        _sellOt(market, treasury, YES, DEFAULT_SEED, 1);
        assertEq(market.totalSupply(YES), 0);
        _settle(market);

        uint256 poolBefore = market.totalMarketCap();
        uint256 treasuryBefore = usdc.balanceOf(treasury);
        uint256 aliceBefore = usdc.balanceOf(alice);
        assertGt(poolBefore, 0);
        assertEq(_claim(market, alice, NO, 100 ether), 0);
        assertEq(usdc.balanceOf(treasury) - treasuryBefore, poolBefore);
        assertEq(usdc.balanceOf(alice), aliceBefore);
        assertEq(market.balanceOf(alice, NO), 0);
        assertEq(market.totalMarketCap(), 0);
        assertEq(usdc.balanceOf(address(market)), 0);
    }

    function _settle(FTMarketV2 market) private {
        vm.warp(controller.getOutcomeEnd(market.questionId()));
        _resolve(market, YES);
        _finalise(market, YES);
    }
}
