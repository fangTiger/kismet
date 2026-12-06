// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {Initializable} from "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import {ProxyAdmin} from "@openzeppelin/contracts/proxy/transparent/ProxyAdmin.sol";
import {ITransparentUpgradeableProxy} from "@openzeppelin/contracts/proxy/transparent/TransparentUpgradeableProxy.sol";
import {FTMarketV2} from "@ft/src/FTMarketV2.sol";
import {IFTMarketV2} from "@ft/src/interfaces/IFTMarketV2.sol";
import {PowerCurve} from "@ft/src/curves/PowerCurve.sol";
import {Errors} from "@ft/lib/Errors.sol";
import {Integrator} from "@ft/lib/Integrator.sol";
import {MarketDeployParams, SwapParams} from "@ft/lib/Market.sol";
import {Call, Result} from "@ft/src/router/Multicallbackable.sol";
import {KismetRouter} from "../../src/kismet/KismetRouter.sol";
import {KismetFixture} from "../utils/KismetFixture.sol";
import {MockCollateral} from "../utils/MockCollateral.sol";

contract KismetRouterV2Mock is KismetRouter {
    constructor(address controller_) KismetRouter(controller_) {}

    function version() external pure returns (uint256) {
        return 2;
    }
}

contract KismetRouterTest is KismetFixture {
    uint256 private constant BUDGET = 450e6;
    bytes32 private constant PROXY_ADMIN_SLOT = 0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103;

    FTMarketV2 private market;

    function setUp() public override {
        super.setUp();
        market = _openMarket(usdc, "Kismet Router", DEFAULT_SEED);
        _fundTrader(usdc, market, alice);
    }

    function test_DefaultLimitsAndFixedFee() public view {
        (uint256 minBuy, uint256 maxBuy, uint256 maxPerMarket) = kismetRouter.tradeLimits();
        assertEq(minBuy, 1e6);
        assertEq(maxBuy, 500e6);
        assertEq(maxPerMarket, 2000e6);
        (address recipient, uint256 feeBps) = kismetRouter.integratorConfig();
        assertEq(recipient, integrator);
        assertEq(feeBps, 100);
        assertEq(kismetRouter.MAXIMUM_INTEGRATOR_FEE_BPS(), 1000);
    }

    function test_BelowMinimumUsesActualPaid() public {
        _buyBudget(2e6);
        uint256 amount = market.balanceOf(alice, YES) / 10;
        amount -= amount % curve.tick();
        (uint256 gross,) = curve.calMintCostByOtDelta(address(market), YES, amount, "");
        uint256 expectedPaid = Integrator.addIntegratorFee(gross, INTEGRATOR_BPS);
        assertLt(expectedPaid, 1e6);

        uint256 spentBefore = _paid();
        vm.expectRevert(KismetRouter.BuyBelowMinimum.selector);
        vm.prank(alice);
        kismetRouter.buyWithCollateral(address(market), alice, YES, 2e6, 0, "", _guessWithEpsilon(amount, 1 ether));
        assertEq(_paid(), spentBefore);
    }

    function test_BuyAboveSingleLimitReverts() public {
        vm.expectRevert(KismetRouter.BuyAboveMaximum.selector);
        _submitBudget(600e6);
        assertEq(_paid(), 0);
    }

    function test_ConfiguredLimitsAreInclusiveAndApplyToExactOt() public {
        uint256 amount = 10_000 ether;
        (uint256 gross,) = curve.calMintCostByOtDelta(address(market), YES, amount, "");
        uint256 paid = Integrator.addIntegratorFee(gross, INTEGRATOR_BPS);

        vm.expectRevert(KismetRouter.InvalidTradeLimits.selector);
        kismetRouter.setTradeLimits(paid, paid - 1, paid);

        kismetRouter.setTradeLimits(1e6, paid - 1, paid);
        vm.expectRevert(KismetRouter.BuyAboveMaximum.selector);
        _buyOt(market, alice, YES, amount, paid);

        kismetRouter.setTradeLimits(paid, paid, paid);
        _buyOt(market, alice, YES, amount, paid);
        assertEq(_paid(), paid);
    }

    function test_SetTradeLimitsRejectsZeroMinimumAndSingleLimitAboveCumulativeLimit() public {
        vm.expectRevert(KismetRouter.InvalidTradeLimits.selector);
        kismetRouter.setTradeLimits(0, 500e6, 2000e6);
        vm.expectRevert(KismetRouter.InvalidTradeLimits.selector);
        kismetRouter.setTradeLimits(1e6, 501e6, 500e6);
        (uint256 minBuy, uint256 maxBuy, uint256 maxPerMarket) = kismetRouter.tradeLimits();
        assertEq(minBuy, 1e6);
        assertEq(maxBuy, 500e6);
        assertEq(maxPerMarket, 2000e6);
    }

    function test_BuyOnlyAllowsPayerAsReceiver() public {
        vm.expectRevert(KismetRouter.BuyReceiverMustBePayer.selector);
        vm.prank(alice);
        kismetRouter.buyExactOt(address(market), bob, YES, 10_000 ether, 500e6, "");

        vm.expectRevert(KismetRouter.BuyReceiverMustBePayer.selector);
        vm.prank(alice);
        kismetRouter.buyWithCollateral(address(market), bob, YES, BUDGET, 0, "", "");
        assertEq(_paid(), 0);
        assertEq(market.balanceOf(bob, YES), 0);
    }

    function test_SameBlockSeparateTradesAccumulateBeforeRejectingFifth() public {
        uint256 blockBefore = block.number;
        uint256 paid = _buyFour();
        assertEq(block.number, blockBefore);
        assertEq(_paid(), paid);

        vm.expectRevert(KismetRouter.MarketBuyLimitExceeded.selector);
        _submitBudget(BUDGET);
        assertEq(block.number, blockBefore);
        assertEq(_paid(), paid);
    }

    function test_CumulativeLimitIsPerPayerAndMarketAcrossOutcomes() public {
        uint256 paid = _buyFour();
        vm.expectRevert(KismetRouter.MarketBuyLimitExceeded.selector);
        vm.prank(alice);
        kismetRouter.buyWithCollateral(address(market), alice, NO, 300e6, 0, "", "");

        _fundTrader(usdc, market, bob);
        vm.prank(bob);
        kismetRouter.buyWithCollateral(address(market), bob, NO, 300e6, 0, "", "");
        assertGt(kismetRouter.cumulativePaid(bob, address(market)), 0);

        FTMarketV2 other = _openMarket(usdc, "Other market", DEFAULT_SEED);
        vm.prank(alice);
        kismetRouter.buyWithCollateral(address(other), alice, YES, 300e6, 0, "", "");
        assertGt(kismetRouter.cumulativePaid(alice, address(other)), 0);
        assertEq(_paid(), paid);
    }

    function test_MulticallDisallowedFailureRollsBackWholeBatch() public {
        _buyBudget(2e6);
        uint256 spentBefore = _paid();
        uint256 poolBefore = market.totalMarketCap();
        uint256 traderBefore = usdc.balanceOf(alice);
        uint256 balanceBefore = market.balanceOf(alice, YES);

        Call[] memory calls = _fiveBuys(false);
        vm.expectRevert(KismetRouter.MarketBuyLimitExceeded.selector);
        vm.prank(alice);
        kismetRouter.multicall(calls);

        assertEq(_paid(), spentBefore);
        assertEq(market.totalMarketCap(), poolBefore);
        assertEq(usdc.balanceOf(alice), traderBefore);
        assertEq(market.balanceOf(alice, YES), balanceBefore);
    }

    function test_MulticallAllowedFailurePreservesSuccessfulTradesIncludingLaterCall() public {
        uint256 beforeBalance = usdc.balanceOf(alice);
        Call[] memory calls = new Call[](6);
        Call[] memory buys = _fiveBuys(true);
        for (uint256 i; i < buys.length; ++i) {
            calls[i] = buys[i];
        }
        calls[5] = Call({allowFailure: false, callData: _buyCall(100e6)});

        vm.prank(alice);
        Result[] memory results = kismetRouter.multicall(calls);

        for (uint256 i; i < 4; ++i) {
            assertTrue(results[i].success);
        }
        assertFalse(results[4].success);
        assertEq(results[4].returnData, abi.encodeWithSelector(KismetRouter.MarketBuyLimitExceeded.selector));
        assertTrue(results[5].success);
        uint256 paid = beforeBalance - usdc.balanceOf(alice);
        _assertCloseToBudget(paid, 4 * BUDGET + 100e6);
        assertEq(_paid(), paid);
    }

    function test_UpgradePreservesLimitsIntegratorAndCumulativePaid() public {
        kismetRouter.setTradeLimits(2e6, 499e6, 2000e6);
        kismetRouter.setIntegratorConfig(bob, 125);
        uint256 paid = _buyFour();
        KismetRouterV2Mock implementation = new KismetRouterV2Mock(address(controller));
        address proxyAdmin = address(uint160(uint256(vm.load(address(kismetRouter), PROXY_ADMIN_SLOT))));
        ProxyAdmin(proxyAdmin)
            .upgradeAndCall(ITransparentUpgradeableProxy(address(kismetRouter)), address(implementation), "");

        assertEq(KismetRouterV2Mock(address(kismetRouter)).version(), 2);
        assertEq(_paid(), paid);
        (uint256 minBuy, uint256 maxBuy,) = kismetRouter.tradeLimits();
        assertEq(minBuy, 2e6);
        assertEq(maxBuy, 499e6);
        (address recipient, uint256 feeBps) = kismetRouter.integratorConfig();
        assertEq(recipient, bob);
        assertEq(feeBps, 125);
        vm.expectRevert(KismetRouter.MarketBuyLimitExceeded.selector);
        _submitBudget(300e6);
    }

    function test_ReplacementProxyStartsWithFreshQuota() public {
        uint256 oldPaid = _buyFour();
        KismetRouter oldRouter = kismetRouter;
        kismetRouter = _deployKismetRouter();
        controller.setRouter(address(kismetRouter));
        assertEq(_paid(), 0);
        assertEq(oldRouter.cumulativePaid(alice, address(market)), oldPaid);

        vm.prank(alice);
        usdc.approve(address(kismetRouter), type(uint256).max);
        _assertCloseToBudget(_buyBudget(300e6), 300e6);
    }

    function test_SaleRestoresOnlyNetProceedsToQuota() public {
        uint256 paid = _buyFour();
        vm.expectRevert(KismetRouter.MarketBuyLimitExceeded.selector);
        _submitBudget(400e6);
        uint256 amount = market.balanceOf(alice, YES) / 2;
        amount -= amount % curve.tick();
        uint256 beforeBalance = usdc.balanceOf(alice);

        _sellOt(market, alice, YES, amount, 1);

        uint256 net = usdc.balanceOf(alice) - beforeBalance;
        assertGt(net, 300e6);
        assertLt(net, paid);
        assertEq(_paid(), paid - net);
        uint256 bought = _buyBudget(400e6);
        assertEq(_paid(), paid - net + bought);
    }

    function test_SaleOfTransferredOtFloorsQuotaAtZero() public {
        uint256 paid = _buyBudget(2e6);
        _fundTrader(usdc, market, bob);
        vm.prank(bob);
        kismetRouter.buyWithCollateral(address(market), bob, YES, BUDGET, 0, "", "");

        uint256 bobOt = market.balanceOf(bob, YES);
        vm.prank(bob);
        assertTrue(market.transfer(alice, YES, bobOt));
        uint256 bobPaid = kismetRouter.cumulativePaid(bob, address(market));

        uint256 balanceBefore = usdc.balanceOf(alice);
        _sellOt(market, alice, YES, bobOt, 1);
        assertGt(usdc.balanceOf(alice) - balanceBefore, paid);
        assertEq(_paid(), 0);
        assertEq(kismetRouter.cumulativePaid(bob, address(market)), bobPaid);
    }

    function test_BuySlippageChecksMaxCostAndMinOt() public {
        uint256 amount = 10_000 ether;
        (uint256 gross,) = curve.calMintCostByOtDelta(address(market), YES, amount, "");
        uint256 paid = Integrator.addIntegratorFee(gross, INTEGRATOR_BPS);
        vm.expectRevert(Errors.RouterSlippage.selector);
        _buyOt(market, alice, YES, amount, paid - 1);

        vm.expectRevert(Errors.RouterSlippage.selector);
        vm.prank(alice);
        kismetRouter.buyWithCollateral(address(market), alice, YES, BUDGET, type(uint256).max, "", "");
        assertEq(_paid(), 0);
        assertEq(market.balanceOf(alice, YES), 0);
    }

    function test_ExactOtSellChecksSlippageAndEmitsActualFeesForCaller() public {
        uint256 paid = _buyBudget(BUDGET);
        uint256 amount = 2300 ether;
        (uint256 gross, uint256 protocolFee) = curve.calRedeemValueByOtDelta(address(market), YES, amount, "");
        uint256 integratorFee = Integrator.calIntegratorFee(gross, INTEGRATOR_BPS);
        uint256 net = gross - integratorFee;
        uint256 held = market.balanceOf(alice, YES);

        vm.expectRevert(Errors.RouterSlippage.selector);
        _sellOt(market, alice, YES, amount, net + 1);
        assertEq(market.balanceOf(alice, YES), held);
        assertEq(_paid(), paid);

        uint256 poolBefore = market.totalMarketCap();
        uint256 treasuryBefore = usdc.balanceOf(treasury);
        uint256 integratorBefore = usdc.balanceOf(integrator);
        vm.expectEmit(address(kismetRouter));
        emit KismetRouter.KismetSell(alice, address(market), YES, net, protocolFee, integratorFee, amount);
        vm.prank(alice);
        kismetRouter.sellExactOt(address(market), bob, YES, amount, net, "");

        assertEq(usdc.balanceOf(bob), net);
        assertEq(market.balanceOf(alice, YES), held - amount);
        assertEq(_paid(), paid - net);
        assertEq(kismetRouter.cumulativePaid(bob, address(market)), 0);
        assertEq(poolBefore - market.totalMarketCap(), net + protocolFee + integratorFee);
        assertEq(usdc.balanceOf(treasury) - treasuryBefore, protocolFee);
        assertEq(usdc.balanceOf(integrator) - integratorBefore, integratorFee);
    }

    function test_TargetSellAllowsSmallShortfallWithExplicitMinimumAndMaxOt() public {
        uint256 paid = _buyBudget(BUDGET);
        uint256 amount = 2300 ether;
        (uint256 gross,) = curve.calRedeemValueByOtDelta(address(market), YES, amount, "");
        uint256 net = Integrator.subIntegratorFee(gross, INTEGRATOR_BPS);
        uint256 target = net + gross / 4000;
        bytes memory guess = _guessWithEpsilon(amount, 0.001 ether);

        vm.expectRevert(Errors.RouterSlippage.selector);
        vm.prank(alice);
        kismetRouter.sellForCollateral(address(market), alice, YES, target, amount, target, "", guess);
        vm.expectRevert(Errors.RouterSlippage.selector);
        vm.prank(alice);
        kismetRouter.sellForCollateral(address(market), alice, YES, target, amount - 1, net, "", guess);
        assertEq(_paid(), paid);

        uint256 beforeBalance = usdc.balanceOf(alice);
        vm.prank(alice);
        kismetRouter.sellForCollateral(address(market), alice, YES, target, amount, net, "", guess);

        assertEq(usdc.balanceOf(alice) - beforeBalance, net);
        assertLt(net, target);
        assertLe(target - net, target / 1000);
        assertEq(_paid(), paid - net);
    }

    function test_BothSellPathsRejectZeroNetWithoutBurningOt() public {
        FTMarketV2 dust = _openMarket(usdc, "Dust market", 0.92 ether);
        uint256 amount = curve.tick();
        vm.prank(treasury);
        assertTrue(dust.transfer(alice, YES, amount));
        vm.prank(alice);
        assertTrue(dust.setOperator(address(kismetRouter), true));
        (uint256 proceeds,) = curve.calRedeemValueByOtDelta(address(dust), YES, amount, "");
        assertEq(proceeds, 0);
        uint256 supplyBefore = dust.totalSupply(YES);
        uint256 poolBefore = dust.totalMarketCap();
        bytes memory guess = _guessWithEpsilon(amount, 1 ether);
        (uint256 guessedOt, uint256 guessedProceeds) = curve.calOtDeltaByRedeemValue(address(dust), YES, 2, guess);
        assertEq(guessedOt, amount);
        assertEq(guessedProceeds, 0);

        vm.expectRevert(Errors.MarketZeroRedemption.selector);
        _sellOt(dust, alice, YES, amount, 0);
        vm.expectRevert(Errors.MarketZeroRedemption.selector);
        vm.prank(alice);
        kismetRouter.sellForCollateral(address(dust), alice, YES, 1, amount, 0, "", guess);

        assertEq(dust.balanceOf(alice, YES), amount);
        assertEq(dust.balanceOf(address(kismetRouter), YES), 0);
        assertEq(dust.totalSupply(YES), supplyBefore);
        assertEq(dust.totalMarketCap(), poolBefore);
    }

    function test_DefaultBuyFeesAt100UsdcCurveCostAndCallerEvent() public {
        // 线性曲线让单笔报价落在 100 USDC，避免默认曲线的 tick 跨过该价格。
        curve = new PowerCurve(0, 1 ether, 2 ether, 0.5 ether, 5 ether, 0.0567 ether, 1.59 ether, 1);
        vm.prank(operator);
        controller.setWhitelistedCurve(address(curve), true);
        market = _openMarket(usdc, "100 USDC curve cost", 1 ether);
        uint256 ot = 100 ether;
        (uint256 expectedGross, uint256 expectedProtocolFee) = curve.calMintCostByOtDelta(address(market), YES, ot, "");
        assertEq(expectedGross, 101e6);
        assertEq(expectedProtocolFee, 1e6);
        uint256 treasuryBefore = usdc.balanceOf(treasury);
        uint256 integratorBefore = usdc.balanceOf(integrator);
        uint256 beforeBalance = usdc.balanceOf(alice);

        vm.expectEmit(address(kismetRouter));
        emit KismetRouter.KismetBuy(alice, address(market), YES, 102.01e6, 1e6, 1.01e6, ot);
        _buyOt(market, alice, YES, ot, 102.01e6);

        assertEq(treasuryBefore + 1e6, usdc.balanceOf(treasury));
        assertEq(integratorBefore + 1.01e6, usdc.balanceOf(integrator));
        assertEq(beforeBalance - usdc.balanceOf(alice), 102.01e6);
        assertEq(_paid(), 102.01e6);
        assertEq(market.balanceOf(alice, YES), ot);
    }

    function test_TradeAbiHasNoIntegratorParameters() public {
        assertEq(
            KismetRouter.buyExactOt.selector,
            bytes4(keccak256("buyExactOt(address,address,uint256,uint256,uint256,bytes)"))
        );
        assertEq(
            KismetRouter.buyWithCollateral.selector,
            bytes4(keccak256("buyWithCollateral(address,address,uint256,uint256,uint256,bytes,bytes)"))
        );
        assertEq(
            KismetRouter.sellExactOt.selector,
            bytes4(keccak256("sellExactOt(address,address,uint256,uint256,uint256,bytes)"))
        );
        assertEq(
            KismetRouter.sellForCollateral.selector,
            bytes4(keccak256("sellForCollateral(address,address,uint256,uint256,uint256,uint256,bytes,bytes)"))
        );

        bytes memory params = abi.encode(
            address(market), alice, YES, SwapParams(true, 10_000 ether, false, BUDGET), "", "", bob, uint256(0)
        );
        bytes4[2] memory legacySelectors = [
            bytes4(keccak256("swap(address,address,uint256,(bool,uint256,bool,uint256),bytes,bytes,address,uint256)")),
            bytes4(
                keccak256(
                    "swapMarketV2(address,address,uint256,(bool,uint256,bool,uint256),bytes,bytes,address,uint256)"
                )
            )
        ];
        for (uint256 i; i < legacySelectors.length; ++i) {
            vm.prank(alice);
            (bool success, bytes memory data) = address(kismetRouter).call(abi.encodePacked(legacySelectors[i], params));
            assertFalse(success);
            assertEq(data.length, 0);
        }
    }

    function test_HotWalletCannotAdjustLimitsOrIntegratorEvenViaMulticall() public {
        assertTrue(adaptor.hasRole(adaptor.CREATOR_ROLE(), creator));
        assertTrue(adaptor.hasRole(adaptor.RESOLVER_ROLE(), creator));
        bytes memory unauthorized =
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, creator, bytes32(0));
        vm.expectRevert(unauthorized);
        vm.prank(creator);
        kismetRouter.setTradeLimits(2e6, 300e6, 1000e6);
        vm.expectRevert(unauthorized);
        vm.prank(creator);
        kismetRouter.setIntegratorConfig(creator, 0);

        Call[] memory calls = new Call[](1);
        calls[0] = Call({allowFailure: true, callData: abi.encodeCall(KismetRouter.setIntegratorConfig, (creator, 0))});
        vm.prank(creator);
        Result[] memory results = kismetRouter.multicall(calls);
        assertFalse(results[0].success);
        assertEq(results[0].returnData, unauthorized);
    }

    function test_AdminCanSetFeeRecipientAndRateWithinUpstreamCap() public {
        vm.expectRevert(Errors.RouterIntegratorFeeTooHigh.selector);
        kismetRouter.setIntegratorConfig(bob, 1001);
        vm.expectRevert(Errors.RouterInvalidIntegrator.selector);
        kismetRouter.setIntegratorConfig(address(0), 1);
        kismetRouter.setIntegratorConfig(bob, 1000);
        uint256 amount = 10_000 ether;
        (uint256 gross,) = curve.calMintCostByOtDelta(address(market), YES, amount, "");
        uint256 fee = gross / 10;
        uint256 integratorBefore = usdc.balanceOf(integrator);

        _buyOt(market, alice, YES, amount, gross + fee);
        assertEq(usdc.balanceOf(bob), fee);
        assertEq(usdc.balanceOf(integrator), integratorBefore);
        assertEq(_paid(), gross + fee);
    }

    function test_BlacklistedIntegratorRollsBackQuotaAndTrade() public {
        uint256 traderBefore = usdc.balanceOf(alice);
        uint256 poolBefore = market.totalMarketCap();
        usdc.setBlacklisted(integrator, true);
        vm.expectRevert(abi.encodeWithSelector(MockCollateral.Blacklisted.selector, integrator));
        _submitBudget(BUDGET);
        assertEq(_paid(), 0);
        assertEq(market.balanceOf(alice, YES), 0);
        assertEq(usdc.balanceOf(alice), traderBefore);
        assertEq(market.totalMarketCap(), poolBefore);
    }

    function test_NestedCollateralIsRejectedForRegisteredMarket() public {
        MarketDeployParams memory params = market.readMarketDeployParams();
        params.parentTokenId = YES;
        vm.mockCall(address(market), abi.encodeCall(IFTMarketV2.readMarketDeployParams, ()), abi.encode(params));
        vm.expectRevert(Errors.FactoryNestedCollateralNotAllowed.selector);
        _submitBudget(BUDGET);
    }

    function test_ImplementationCannotInitializeAndProxyRejectsNativeCurrency() public {
        KismetRouter implementation = new KismetRouter(address(controller));
        vm.expectRevert(Initializable.InvalidInitialization.selector);
        implementation.initialize(alice, alice, 1 days);

        vm.deal(alice, 1 ether);
        vm.prank(alice);
        (bool success,) = address(kismetRouter).call{value: 1}("");
        assertFalse(success);
        assertEq(address(kismetRouter).balance, 0);
    }

    function test_ClaimAllSimpleWorksAfterFinalisation() public {
        _buyBudget(BUDGET);
        uint256 beforePaid = _paid();
        uint256 end = controller.getOutcomeEnd(market.questionId());
        vm.warp(end);
        _resolve(market, YES);
        vm.warp(end + DISPUTE_WINDOW);
        _finalise(market, YES);

        uint256 expected = market.totalMarketCap() * market.balanceOf(alice, YES) / market.totalSupply(YES);
        vm.prank(alice);
        uint256 payout = kismetRouter.claimAllSimple(address(market), bob);

        assertGt(payout, 0);
        assertEq(payout, expected);
        assertEq(usdc.balanceOf(bob), payout);
        assertEq(market.balanceOf(alice, YES), 0);
        assertEq(_paid(), beforePaid);
    }

    function _buyFour() private returns (uint256 paid) {
        for (uint256 i; i < 4; ++i) {
            uint256 amount = _buyBudget(BUDGET);
            _assertCloseToBudget(amount, BUDGET);
            paid += amount;
        }
    }

    function _buyBudget(uint256 budget) private returns (uint256) {
        uint256 balanceBefore = usdc.balanceOf(alice);
        _submitBudget(budget);
        return balanceBefore - usdc.balanceOf(alice);
    }

    function _submitBudget(uint256 budget) private {
        vm.prank(alice);
        kismetRouter.buyWithCollateral(address(market), alice, YES, budget, 1, "", "");
    }

    function _assertCloseToBudget(uint256 paid, uint256 budget) private pure {
        assertLe(paid, budget);
        assertLe(budget - paid, budget / 400);
    }

    function _paid() private view returns (uint256) {
        return kismetRouter.cumulativePaid(alice, address(market));
    }

    function _fiveBuys(bool allowFailure) private view returns (Call[] memory calls) {
        calls = new Call[](5);
        for (uint256 i; i < calls.length; ++i) {
            calls[i] = Call({allowFailure: i == 4 && allowFailure, callData: _buyCall(BUDGET)});
        }
    }

    function _buyCall(uint256 budget) private view returns (bytes memory) {
        return abi.encodeCall(KismetRouter.buyWithCollateral, (address(market), alice, YES, budget, 1, "", ""));
    }

    function _guessWithEpsilon(uint256 ot, uint256 eps) private pure returns (bytes memory) {
        return abi.encode(ot, uint256(50), eps);
    }
}
