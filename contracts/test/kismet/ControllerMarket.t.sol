// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {FTControllerV2} from "@ft/src/controllerv2/FTControllerV2.sol";
import {MarketParams, QuestionParams} from "@ft/src/controllerv2/ControllerStorage.sol";
import {FTMarketV2} from "@ft/src/FTMarketV2.sol";
import {IFTControllerV2} from "@ft/src/interfaces/IFTControllerV2.sol";
import {Errors} from "@ft/lib/Errors.sol";
import {V2Fixture} from "../utils/V2Fixture.sol";

contract ControllerMarketTest is V2Fixture {
    function test_Controller_AdaptorCanOnlyBeRegisteredOnce() public {
        FTControllerV2 unconfigured = _deployController();
        assertEq(unconfigured.adaptor(), address(0));

        vm.expectRevert(_unauthorizedOperator());
        vm.prank(operator);
        unconfigured.setAdaptor(creator);

        vm.expectRevert(Errors.ControllerInvalidAdaptor.selector);
        unconfigured.setAdaptor(address(0));

        vm.expectEmit(address(unconfigured));
        emit IFTControllerV2.AdaptorSet(creator);
        unconfigured.setAdaptor(creator);

        vm.expectRevert(Errors.ControllerAdaptorAlreadySet.selector);
        unconfigured.setAdaptor(alice);
        assertEq(unconfigured.adaptor(), creator);
    }

    function test_Controller_OnlyDefaultAdminCanReplaceRouter() public {
        assertEq(controller.router(), address(router));

        vm.expectRevert(_unauthorizedOperator());
        vm.prank(operator);
        controller.setRouter(bob);

        vm.expectRevert(Errors.ControllerInvalidRouter.selector);
        controller.setRouter(address(0));

        vm.expectEmit(address(controller));
        emit IFTControllerV2.RouterSet(address(router), bob);
        controller.setRouter(bob);
        assertEq(controller.router(), bob);
    }

    function test_Controller_RejectsMarketDeploymentByNonAdaptor() public {
        (QuestionParams memory question, MarketParams memory params) = _marketParams(address(usdc), "Invalid creator");
        usdc.mint(alice, 1_000_000e6);
        vm.prank(alice);
        usdc.approve(address(controller), type(uint256).max);

        vm.expectRevert(Errors.ControllerOnlyAdaptor.selector);
        vm.prank(alice);
        controller.deployMarket(question, params, oracle, DEFAULT_SEED);
    }

    function test_Controller_RejectsSeedingByNonAdaptor() public {
        FTMarketV2 market = _openMarket(usdc, "Additional seed access", DEFAULT_SEED);
        (uint256[] memory ids, uint256[] memory amounts) = _seedOrder();

        vm.expectRevert(Errors.ControllerOnlyAdaptor.selector);
        vm.prank(alice);
        controller.seedLiquidity(address(market), ids, amounts);

        vm.prank(creator);
        controller.seedLiquidity(address(market), ids, amounts);
        assertEq(market.balanceOf(treasury, YES), 2 * DEFAULT_SEED);
    }

    function test_Controller_RejectsRegisteredMarketAsCollateral() public {
        FTMarketV2 parent = _openMarket(usdc, "Parent market", DEFAULT_SEED);
        (QuestionParams memory question, MarketParams memory params) = _marketParams(address(parent), "Nested market");
        params.parentTokenId = YES;
        vm.prank(treasury);
        assertTrue(parent.transfer(creator, YES, DEFAULT_SEED));
        vm.prank(creator);
        assertTrue(parent.setOperator(address(controller), true));

        vm.expectRevert(Errors.FactoryNestedCollateralNotAllowed.selector);
        vm.prank(creator);
        controller.deployMarket(question, params, oracle, DEFAULT_SEED);

        controller.setWhitelistedCollateral(address(parent), true, 0);
        params.parentTokenId = 0;
        vm.expectRevert(Errors.FactoryNestedCollateralNotAllowed.selector);
        vm.prank(creator);
        controller.deployMarket(question, params, oracle, DEFAULT_SEED);
    }

    function test_Controller_OnlyCreatorCanModifyDeadlineOrAddOutcomes() public {
        FTMarketV2 market = _openMarket(usdc, "Creator-only updates", DEFAULT_SEED);
        bytes32 questionId = market.questionId();
        uint128 newEnd = controller.getOutcomeEnd(questionId) + 1 days;
        string[] memory names = new string[](1);
        names[0] = "Maybe";
        string[] memory images = new string[](1);

        vm.expectRevert(Errors.RegistryOnlyCreator.selector);
        controller.modifyTimestampEnd(questionId, newEnd);
        vm.expectRevert(Errors.RegistryOnlyCreator.selector);
        vm.prank(oracle);
        controller.addOutcomes(questionId, names, images);

        vm.prank(creator);
        controller.modifyTimestampEnd(questionId, newEnd);
        vm.prank(creator);
        controller.addOutcomes(questionId, names, images);
        assertEq(controller.getOutcomeEnd(questionId), newEnd);
        assertEq(controller.getNumOutcomes(questionId), 3);
    }

    function test_Controller_ManualFinalisationSelectorsAreAbsent() public {
        FTMarketV2 market = _openMarket(usdc, "No manual finalisation", DEFAULT_SEED);
        bytes32 questionId = market.questionId();
        bytes[3] memory calls = [
            abi.encodeWithSignature("flag(bytes32)", questionId),
            abi.encodeWithSignature("unflag(bytes32)", questionId),
            abi.encodeWithSignature("finaliseManually(bytes32,uint256)", questionId, YES)
        ];

        for (uint256 i; i < calls.length; ++i) {
            vm.prank(operator);
            (bool success, bytes memory result) = address(controller).call(calls[i]);
            assertFalse(success);
            assertEq(result.length, 0);
        }
    }

    function test_Market_RejectsDirectBuy() public {
        FTMarketV2 market = _openMarket(usdc, "Router-only trades", DEFAULT_SEED);
        usdc.mint(alice, 1_000_000e6);
        vm.prank(alice);
        usdc.approve(address(market), type(uint256).max);

        vm.expectRevert(Errors.MarketOnlyRouter.selector);
        vm.prank(alice);
        market.mintCollateralToExactOt(alice, YES, DEFAULT_SEED, "");
    }

    function test_Market_RejectsDirectSell() public {
        FTMarketV2 market = _openMarket(usdc, "Router-only trades", DEFAULT_SEED);
        vm.prank(treasury);
        assertTrue(market.transfer(alice, YES, DEFAULT_SEED));

        vm.expectRevert(Errors.MarketOnlyRouter.selector);
        vm.prank(alice);
        market.redeemExactOtToCollateral(alice, YES, DEFAULT_SEED, "");
    }

    function test_Market_UsesReplacementRouterForExistingMarket() public {
        FTMarketV2 market = _openMarket(usdc, "Router replacement", DEFAULT_SEED);
        _fundTrader(usdc, market, alice);
        _buyOt(market, alice, YES, DEFAULT_SEED, type(uint256).max);

        controller.setRouter(bob);

        vm.expectRevert(Errors.MarketOnlyRouter.selector);
        _buyOt(market, alice, YES, DEFAULT_SEED, type(uint256).max);

        usdc.mint(bob, 1_000_000e6);
        vm.startPrank(bob);
        usdc.approve(address(market), type(uint256).max);
        market.mintCollateralToExactOt(bob, YES, DEFAULT_SEED, "");
        assertGt(market.redeemExactOtToCollateral(bob, YES, DEFAULT_SEED, ""), 0);
        vm.stopPrank();
    }

    function test_Market_ZeroRedemptionRevertsWithoutBurningOt() public {
        FTMarketV2 market = _openMarket(usdc, "Dust redemption", 0.92 ether);
        uint256 amount = curve.tick();
        vm.prank(treasury);
        assertTrue(market.transfer(alice, YES, amount));
        _fundTrader(usdc, market, alice);
        (uint256 proceeds,) = curve.calRedeemValueByOtDelta(address(market), YES, amount, "");
        assertEq(proceeds, 0);
        uint256 supplyBefore = market.totalSupply(YES);
        uint256 poolBefore = market.totalMarketCap();

        vm.expectRevert(Errors.MarketZeroRedemption.selector);
        _sellOt(market, alice, YES, amount, 0);

        assertEq(market.balanceOf(alice, YES), amount);
        assertEq(market.balanceOf(address(router), YES), 0);
        assertEq(market.totalSupply(YES), supplyBefore);
        assertEq(market.totalMarketCap(), poolBefore);
    }

    function test_Market_WinnerCanClaimDirectly() public {
        FTMarketV2 market = _openMarket(usdc, "Direct claim", DEFAULT_SEED);
        vm.prank(treasury);
        assertTrue(market.transfer(alice, YES, DEFAULT_SEED));

        vm.warp(controller.getOutcomeEnd(market.questionId()));
        _resolve(market, YES);
        _finalise(market, YES);

        uint256 pool = market.totalMarketCap();
        assertGt(pool, 0);
        assertEq(_claim(market, alice, YES, DEFAULT_SEED), pool);
        assertEq(usdc.balanceOf(alice), pool);
        assertEq(market.balanceOf(alice, YES), 0);
    }

    function _unauthorizedOperator() private view returns (bytes memory) {
        return abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, operator, bytes32(0));
    }

    function _seedOrder() private pure returns (uint256[] memory ids, uint256[] memory amounts) {
        ids = new uint256[](1);
        ids[0] = YES;
        amounts = new uint256[](1);
        amounts[0] = DEFAULT_SEED;
    }
}
