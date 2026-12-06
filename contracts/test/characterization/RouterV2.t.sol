// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {FTMarketV2} from "@ft/src/FTMarketV2.sol";
import {FTRouterV2} from "@ft/src/FTRouterV2.sol";
import {Call, Result} from "@ft/src/router/Multicallbackable.sol";
import {Errors} from "@ft/lib/Errors.sol";
import {SwapParams} from "@ft/lib/Market.sol";
import {Integrator} from "@ft/lib/Integrator.sol";
import {FixedPointMathLib} from "@solady/utils/FixedPointMathLib.sol";
import {V2Fixture} from "../utils/V2Fixture.sol";

contract RouterV2CharacterizationTest is V2Fixture {
    FTMarketV2 private market;

    function setUp() public override {
        super.setUp();
        market = _openMarket(usdc, "V2 router baseline", DEFAULT_SEED);
        _fundTrader(usdc, market, alice);
    }

    function test_Swap_MintsExactOtAndRespectsMaxCost() public {
        uint256 amount = 1000 ether;
        (uint256 gross,) = curve.calMintCostByOtDelta(address(market), YES, amount, "");
        uint256 cost = Integrator.addIntegratorFee(gross, INTEGRATOR_BPS);
        uint256 beforeTrade = usdc.balanceOf(alice);

        vm.expectRevert(Errors.RouterSlippage.selector);
        _buyOt(market, alice, YES, amount, cost - 1);

        _buyOt(market, alice, YES, amount, cost);
        assertEq(market.balanceOf(alice, YES), amount);
        assertEq(beforeTrade - usdc.balanceOf(alice), cost);
        assertEq(router.controllerV2(), address(controller));
        assertEq(router.isMarketVersion(address(market)), 2);
    }

    function test_Swap_MintsWithCollateralWithinBudget() public {
        uint256 amount = 2000 ether;
        (uint256 gross,) = curve.calMintCostByOtDelta(address(market), YES, amount, "");
        uint256 fee = Integrator.calIntegratorFee(gross, INTEGRATOR_BPS);
        uint256 budget = gross + fee + gross / 4000;
        uint256 beforeTrade = usdc.balanceOf(alice);
        uint256 integrationBefore = usdc.balanceOf(integrator);

        _buyWithCollateral(market, alice, YES, budget, amount, _guess(amount));

        uint256 paid = beforeTrade - usdc.balanceOf(alice);
        assertGe(market.balanceOf(alice, YES), amount);
        assertGt(paid, 0);
        assertLe(paid, budget);
        assertLe(budget - paid, budget / 1000);
        assertEq(usdc.balanceOf(integrator) - integrationBefore, fee);
    }

    function test_Swap_RedeemsExactOtAndRespectsMinProceeds() public {
        _buyOt(market, alice, YES, 10_000 ether, type(uint256).max);
        uint256 amount = 2300 ether;
        (uint256 gross,) = curve.calRedeemValueByOtDelta(address(market), YES, amount, "");
        uint256 net = Integrator.subIntegratorFee(gross, INTEGRATOR_BPS);
        uint256 beforeTrade = usdc.balanceOf(alice);

        vm.expectRevert(Errors.RouterSlippage.selector);
        _sellOt(market, alice, YES, amount, net + 1);

        _sellOt(market, alice, YES, amount, net);
        assertEq(market.balanceOf(alice, YES), 10_000 ether - amount);
        assertEq(usdc.balanceOf(alice) - beforeTrade, net);
        assertGt(net, 0);
    }

    function test_Swap_RedeemsForTargetCollateralWithinTolerance() public {
        uint256 holding = 10_000 ether;
        _buyOt(market, alice, YES, holding, type(uint256).max);
        uint256 amount = 2300 ether;
        (uint256 gross,) = curve.calRedeemValueByOtDelta(address(market), YES, amount, "");
        uint256 fee = Integrator.calIntegratorFee(gross, INTEGRATOR_BPS);
        uint256 target = gross - fee + gross / 4000;
        uint256 targetGross = Integrator.includeIntegratorFee(target, INTEGRATOR_BPS);
        assertEq(targetGross, FixedPointMathLib.divUp(target * 10_000, 10_000 - INTEGRATOR_BPS));
        (uint256 quotedOt, uint256 quotedGross) =
            curve.calOtDeltaByRedeemValue(address(market), YES, targetGross, _guess(amount));
        assertEq(quotedOt, amount);
        assertEq(quotedGross, gross);

        vm.expectRevert(Errors.RouterSlippage.selector);
        _sellForCollateral(market, alice, YES, target, amount - 1, _guess(amount));

        uint256 beforeTrade = usdc.balanceOf(alice);
        uint256 integrationBefore = usdc.balanceOf(integrator);
        _sellForCollateral(market, alice, YES, target, amount, _guess(amount));

        uint256 payout = usdc.balanceOf(alice) - beforeTrade;
        assertEq(holding - market.balanceOf(alice, YES), amount);
        assertEq(payout, gross - fee);
        // 42 的迭代搜索允许低于目标金额的报价，误差由 guess 参数控制。
        assertLt(payout, target);
        assertLe(target - payout, target / 1000);
        assertEq(usdc.balanceOf(integrator) - integrationBefore, fee);
    }

    function test_Swap_RejectsUnregisteredMarket() public {
        vm.expectRevert(Errors.RouterInvalidMarket.selector);
        vm.prank(alice);
        router.swap(
            address(usdc),
            alice,
            YES,
            SwapParams(true, 1000 ether, false, type(uint256).max),
            "",
            "",
            integrator,
            INTEGRATOR_BPS
        );
    }

    function test_Multicall_AllowedFailurePreservesBothSuccessfulSwaps() public {
        uint256 balanceBefore = usdc.balanceOf(alice);
        uint256 poolBefore = market.totalMarketCap();
        uint256 treasuryBefore = usdc.balanceOf(treasury);
        uint256 integrationBefore = usdc.balanceOf(integrator);

        Result[] memory results = _multicall(alice, _batch(true));

        assertEq(results.length, 3);
        assertTrue(results[0].success);
        assertFalse(results[1].success);
        assertEq(results[1].returnData, abi.encodeWithSelector(Errors.RouterSlippage.selector));
        assertTrue(results[2].success);
        assertEq(market.balanceOf(alice, YES), 1000 ether);
        assertEq(market.balanceOf(alice, NO), 2000 ether);
        assertGt(market.totalMarketCap(), poolBefore);
        assertEq(
            balanceBefore - usdc.balanceOf(alice),
            market.totalMarketCap() - poolBefore + usdc.balanceOf(treasury) - treasuryBefore
                + usdc.balanceOf(integrator) - integrationBefore
        );
    }

    function test_Multicall_DisallowedFailureRollsBackEarlierSwap() public {
        uint256 balanceBefore = usdc.balanceOf(alice);
        uint256 poolBefore = market.totalMarketCap();
        uint256 treasuryBefore = usdc.balanceOf(treasury);
        uint256 integrationBefore = usdc.balanceOf(integrator);
        Call[] memory calls = _batch(false);

        vm.expectRevert(Errors.RouterSlippage.selector);
        _multicall(alice, calls);

        assertEq(market.balanceOf(alice, YES), 0);
        assertEq(market.balanceOf(alice, NO), 0);
        assertEq(market.totalSupply(YES), DEFAULT_SEED);
        assertEq(market.totalMarketCap(), poolBefore);
        assertEq(usdc.balanceOf(address(market)), poolBefore);
        assertEq(usdc.balanceOf(alice), balanceBefore);
        assertEq(usdc.balanceOf(treasury), treasuryBefore);
        assertEq(usdc.balanceOf(integrator), integrationBefore);
    }

    function test_ClaimAllSimple_ClaimsMultipleWinningOutcomesForReceiver() public {
        _buyOt(market, alice, YES, 1000 ether, type(uint256).max);
        _buyOt(market, alice, NO, 2000 ether, type(uint256).max);
        uint256 winners = YES | NO;
        vm.warp(controller.getOutcomeEnd(market.questionId()));
        _resolve(market, winners);

        vm.expectRevert(Errors.RouterNotClaimableYet.selector);
        vm.prank(alice);
        router.claimAllSimple(address(market), bob);

        _finalise(market, winners);

        uint256 poolBefore = market.totalMarketCap();
        uint256 expected = poolBefore * 3000 ether / (market.totalSupply(YES) + market.totalSupply(NO));
        uint256 beforeClaim = usdc.balanceOf(bob);

        vm.prank(alice);
        uint256 payout = router.claimAllSimple(address(market), bob);

        assertGt(payout, 0);
        assertEq(payout, expected);
        assertEq(usdc.balanceOf(bob) - beforeClaim, payout);
        assertEq(market.balanceOf(alice, YES), 0);
        assertEq(market.balanceOf(alice, NO), 0);
        assertEq(market.balanceOf(address(router), YES), 0);
        assertEq(market.balanceOf(address(router), NO), 0);
        assertEq(market.totalMarketCap(), poolBefore - payout);
    }

    function _batch(bool allowFailure) private view returns (Call[] memory calls) {
        calls = new Call[](3);
        calls[0] = Call({
            allowFailure: false,
            callData: abi.encodeCall(
                FTRouterV2.swap,
                (
                    address(market),
                    alice,
                    YES,
                    SwapParams(true, 1000 ether, false, type(uint256).max),
                    "",
                    "",
                    integrator,
                    INTEGRATOR_BPS
                )
            )
        });
        calls[1] = Call({
            allowFailure: allowFailure,
            callData: abi.encodeCall(
                FTRouterV2.swap,
                (
                    address(market),
                    alice,
                    YES,
                    SwapParams(false, 100 ether, true, type(uint256).max),
                    "",
                    "",
                    integrator,
                    INTEGRATOR_BPS
                )
            )
        });
        calls[2] = Call({
            allowFailure: false,
            callData: abi.encodeCall(
                FTRouterV2.swapMarketV2,
                (
                    address(market),
                    alice,
                    NO,
                    SwapParams(true, 2000 ether, false, type(uint256).max),
                    "",
                    "",
                    integrator,
                    INTEGRATOR_BPS
                )
            )
        });
    }

    function _guess(uint256 amount) private pure returns (bytes memory) {
        return abi.encode(amount, uint256(50), uint256(0.001 ether));
    }
}
