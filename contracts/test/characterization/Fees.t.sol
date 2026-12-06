// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {FTMarketV2} from "@ft/src/FTMarketV2.sol";
import {PowerMath} from "@ft/src/curves/math/PowerMath.sol";
import {FixedPointMathLib} from "@solady/utils/FixedPointMathLib.sol";
import {Integrator} from "@ft/lib/Integrator.sol";
import {RedeemMath} from "@ft/lib/RedeemMath.sol";
import {V2Fixture} from "../utils/V2Fixture.sol";

contract FeeCharacterizationTest is V2Fixture {
    using PowerMath for PowerMath.CurveParams;

    uint256 private constant SCALE = 1e12;

    FTMarketV2 private market;

    struct Balances {
        uint256 trader;
        uint256 treasury;
        uint256 integration;
        uint256 pool;
    }

    function setUp() public override {
        super.setUp();
        market = _openMarket(usdc, "Fee baseline", DEFAULT_SEED);
        _fundTrader(usdc, market, alice);
    }

    function test_Fees_MintBasesAndRoundingAtDefaultRate() public {
        assertEq(controller.getDefaultFeeRate(), DEFAULT_FEE);
        assertEq(controller.getFeeRate(address(market)), DEFAULT_FEE);
        _assertMintFees(10_123.45 ether, DEFAULT_FEE);
    }

    function test_Fees_OperatorOverridesOnlySelectedMarket() public {
        FTMarketV2 other = _openMarket(usdc, "Unchanged default rate", DEFAULT_SEED);
        uint80 overrideRate = 0.027 ether;
        bytes32 role = keccak256("OPERATOR_ROLE");

        vm.expectRevert(abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, alice, role));
        vm.prank(alice);
        controller.setFeeRateOverride(address(market), overrideRate, true);

        vm.prank(operator);
        controller.setFeeRateOverride(address(market), overrideRate, true);
        assertEq(controller.getFeeRate(address(market)), overrideRate);
        assertEq(controller.getFeeRate(address(other)), DEFAULT_FEE);
        assertEq(controller.getDefaultFeeRate(), DEFAULT_FEE);
        _assertMintFees(10_123.45 ether, overrideRate);
        _assertRedeemFees(2_345.67 ether, overrideRate);

        vm.prank(operator);
        controller.setFeeRateOverride(address(market), 0, false);
        assertEq(controller.getFeeRate(address(market)), DEFAULT_FEE);
    }

    function test_Fees_RedeemBasesRoundingAndPoolAccounting() public {
        _buyOt(market, alice, YES, 10_123.45 ether, type(uint256).max);
        _assertRedeemFees(2_345.67 ether, DEFAULT_FEE);
    }

    function test_Fees_SeedChargesOnlyProtocolFeePerOutcome() public {
        uint256 seed = 10_123.45 ether;
        uint256 cost18 = _curveDelta(0, seed);
        uint256 protocol18 = FixedPointMathLib.mulDivUp(cost18, DEFAULT_FEE, 1 ether);
        uint256 grossPerOutcome = FixedPointMathLib.divUp(cost18 + protocol18, SCALE);
        uint256 protocolPerOutcome = protocol18 / SCALE;
        uint256 treasuryBefore = usdc.balanceOf(treasury);
        uint256 integratorBefore = usdc.balanceOf(integrator);
        uint256 creatorBefore = usdc.balanceOf(creator);

        FTMarketV2 seeded = _openMarket(usdc, "Seed fees", seed);

        // 每个结果分别向上取整实付、向下取整入账的协议费，再求和。
        assertGt(protocolPerOutcome, 0);
        assertEq(usdc.balanceOf(treasury) - treasuryBefore, 2 * protocolPerOutcome);
        assertEq(usdc.balanceOf(integrator), integratorBefore);
        assertEq(creatorBefore - usdc.balanceOf(creator), 2 * grossPerOutcome);
        assertEq(seeded.totalMarketCap(), 2 * (grossPerOutcome - protocolPerOutcome));
        assertEq(usdc.balanceOf(address(seeded)), seeded.totalMarketCap());
        assertEq(seeded.balanceOf(treasury, YES), seed);
        assertEq(seeded.balanceOf(treasury, NO), seed);
    }

    function test_Redeem_TaxFlatThroughKinkThenRisesAndProceedsFall() public {
        _buyOt(market, alice, YES, 10_123.45 ether, type(uint256).max);
        uint256 amount = 2_345.67 ether;
        uint256 start = market.timestampStart();

        (uint256 earlyProceeds, uint256 earlyProtocol) = curve.calRedeemValueByOtDelta(address(market), YES, amount, "");
        uint256 earlyTax = _redeemTaxRate(amount);

        vm.warp(start + MARKET_DURATION / 2);
        (uint256 kinkProceeds, uint256 kinkProtocol) = curve.calRedeemValueByOtDelta(address(market), YES, amount, "");
        assertEq(_redeemTaxRate(amount), earlyTax);
        assertEq(kinkProceeds, earlyProceeds);
        assertEq(kinkProtocol, earlyProtocol);

        vm.warp(start + MARKET_DURATION * 3 / 4);
        (uint256 lateProceeds,) = curve.calRedeemValueByOtDelta(address(market), YES, amount, "");
        assertGt(earlyTax, 0);
        assertGt(_redeemTaxRate(amount), earlyTax);
        assertGt(lateProceeds, 0);
        assertLt(lateProceeds, kinkProceeds);
        _assertRedeemFees(amount, DEFAULT_FEE);
    }

    function _assertMintFees(uint256 amount, uint80 rate) private {
        uint256 supply = market.totalSupply(YES);
        uint256 cost18 = _curveDelta(supply, supply + amount);
        uint256 protocol18 = FixedPointMathLib.mulDivUp(cost18, rate, 1 ether);
        uint256 gross = FixedPointMathLib.divUp(cost18 + protocol18, SCALE);
        uint256 protocol = protocol18 / SCALE;
        uint256 integration = Integrator.calIntegratorFee(gross, INTEGRATOR_BPS);

        Balances memory beforeTrade = _balances();
        _buyOt(market, alice, YES, amount, gross + integration);
        Balances memory afterTrade = _balances();

        assertGt(protocol, 0);
        assertGt(integration, Integrator.calIntegratorFee(FixedPointMathLib.divUp(cost18, SCALE), INTEGRATOR_BPS));
        assertEq(afterTrade.treasury - beforeTrade.treasury, protocol);
        assertEq(afterTrade.integration - beforeTrade.integration, integration);
        assertEq(beforeTrade.trader - afterTrade.trader, gross + integration);
        assertEq(afterTrade.pool - beforeTrade.pool, gross - protocol);
        assertEq(usdc.balanceOf(address(market)), afterTrade.pool);
        assertEq(market.totalSupply(YES), supply + amount);
    }

    function _assertRedeemFees(uint256 amount, uint80 rate) private {
        uint256 supply = market.totalSupply(YES);
        PowerMath.CurveParams memory params = curve.readCurve();
        uint256 protocol;
        uint256 integration;
        uint256 net;
        {
            uint256 untaxed18 = params.calCost(supply) - params.calCostUp(supply - amount);
            uint256 afterTax18 = untaxed18 * (1 ether - _redeemTaxRate(amount)) / 1 ether;
            uint256 protocol18 = FixedPointMathLib.mulDivUp(afterTax18, rate, 1 ether);
            protocol = protocol18 / SCALE;
            uint256 gross = (afterTax18 - protocol18) / SCALE;
            integration = Integrator.calIntegratorFee(gross, INTEGRATOR_BPS);
            net = gross - integration;

            assertGt(protocol, 0);
            assertGt(integration, 0);
            assertLt(protocol, FixedPointMathLib.mulDivUp(untaxed18, rate, 1 ether) / SCALE);
            assertLt(integration, Integrator.calIntegratorFee(afterTax18 / SCALE, INTEGRATOR_BPS));
        }

        Balances memory beforeTrade = _balances();
        _sellOt(market, alice, YES, amount, net);
        Balances memory afterTrade = _balances();

        assertEq(afterTrade.treasury - beforeTrade.treasury, protocol);
        assertEq(afterTrade.integration - beforeTrade.integration, integration);
        assertEq(afterTrade.trader - beforeTrade.trader, net);
        assertEq(beforeTrade.pool - afterTrade.pool, net + integration + protocol);
        assertEq(usdc.balanceOf(address(market)), afterTrade.pool);
        assertEq(market.totalSupply(YES), supply - amount);
    }

    function _curveDelta(uint256 from, uint256 to) private view returns (uint256) {
        PowerMath.CurveParams memory params = curve.readCurve();
        return params.calCostUp(to) - params.calCost(from);
    }

    function _redeemTaxRate(uint256 amount) private view returns (uint256) {
        RedeemMath.RedeemParams memory params = RedeemMath.newRedeemParams(
            market.timestampStart(),
            controller.getOutcomeEnd(market.questionId()),
            uint128(block.timestamp),
            curve.timeKink(),
            curve.timeExponent(),
            curve.growthC1(),
            curve.growthC2()
        );
        return RedeemMath.calRedeemTaxRate(params, market.totalSupply(YES) + curve.start(), amount + curve.start());
    }

    function _balances() private view returns (Balances memory) {
        return
            Balances(
                usdc.balanceOf(alice), usdc.balanceOf(treasury), usdc.balanceOf(integrator), market.totalMarketCap()
            );
    }
}
