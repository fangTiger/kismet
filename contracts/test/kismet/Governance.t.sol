// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {Initializable} from "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import {FTControllerV2} from "@ft/src/controllerv2/FTControllerV2.sol";
import {FTMarketV2} from "@ft/src/FTMarketV2.sol";
import {Errors} from "@ft/lib/Errors.sol";
import {KismetBadge} from "../../src/kismet/KismetBadge.sol";
import {KismetRouter} from "../../src/kismet/KismetRouter.sol";
import {GovernanceFixture} from "../utils/GovernanceFixture.sol";

contract GovernanceTest is GovernanceFixture {
    FTMarketV2 private market;
    uint256 private constant BUDGET = 100e6;

    function setUp() public override {
        super.setUp();
        market = _openMarket(usdc, "Governance market", DEFAULT_SEED);
        _fundTrader(usdc, market, alice);
    }

    function test_DeploymentAssignsHotAndPrivilegedRoles() public view {
        _assertRoleAssignment(adaptor, adaptor.CREATOR_ROLE(), creator, PRIVILEGED);
        _assertRoleAssignment(adaptor, adaptor.RESOLVER_ROLE(), creator, PRIVILEGED);
        _assertRoleAssignment(adaptor, adaptor.FINALISER_ROLE(), PRIVILEGED, creator);
        _assertRoleAssignment(controller, GUARDIAN_ROLE, PRIVILEGED, creator);
        _assertRoleAssignment(controller, UNPAUSER_ROLE, PRIVILEGED, creator);
        _assertRoleAssignment(controller, OPERATOR_ROLE, PRIVILEGED, creator);
        _assertRoleAssignment(controller, ADMIN_ROLE, PRIVILEGED, creator);
        _assertRoleAssignment(adaptor, ADMIN_ROLE, PRIVILEGED, creator);
        _assertRoleAssignment(kismetRouter, ADMIN_ROLE, PRIVILEGED, creator);
        assertFalse(controller.hasRole(OPERATOR_ROLE, operator));
        assertFalse(adaptor.hasRole(adaptor.FINALISER_ROLE(), finaliser));
        assertEq(_proxyAdmin(address(controller)).owner(), PRIVILEGED);
        assertEq(_proxyAdmin(address(kismetRouter)).owner(), PRIVILEGED);

        (address configuredTreasury, uint80 feeRate,,,,) = controller.getConfig(address(market));
        (address configuredIntegrator, uint256 integratorFee) = kismetRouter.integratorConfig();
        assertEq(configuredTreasury, treasury);
        assertEq(configuredIntegrator, integrator);
        assertEq(feeRate, DEFAULT_FEE);
        assertEq(integratorFee, INTEGRATOR_BPS);
        assertEq(controller.router(), address(kismetRouter));
        assertEq(controller.adaptor(), address(adaptor));
    }

    function test_AdminAloneCanConfigureLimitsIntegratorAndRouter() public {
        address newIntegrator = makeAddr("newIntegrator");
        address newRouter = makeAddr("newRouter");

        _expectDenied(creator, ADMIN_ROLE);
        kismetRouter.setTradeLimits(2e6, 200e6, 800e6);
        _expectDenied(creator, ADMIN_ROLE);
        kismetRouter.setIntegratorConfig(newIntegrator, 50);
        _expectDenied(creator, ADMIN_ROLE);
        controller.setRouter(newRouter);

        vm.startPrank(PRIVILEGED);
        kismetRouter.setTradeLimits(2e6, 200e6, 800e6);
        kismetRouter.setIntegratorConfig(newIntegrator, 50);
        controller.setRouter(newRouter);
        vm.stopPrank();

        (uint256 minBuy, uint256 maxBuy, uint256 maxMarket) = kismetRouter.tradeLimits();
        assertEq(minBuy, 2e6);
        assertEq(maxBuy, 200e6);
        assertEq(maxMarket, 800e6);
        (address configuredIntegrator, uint256 fee) = kismetRouter.integratorConfig();
        assertEq(configuredIntegrator, newIntegrator);
        assertEq(fee, 50);
        assertEq(controller.router(), newRouter);
    }

    function test_AdaptorRegistrationIsAdminOnlyAndOneTime() public {
        address replacement = makeAddr("newAdaptor");
        _expectDenied(creator, ADMIN_ROLE);
        controller.setAdaptor(replacement);

        vm.expectRevert(Errors.ControllerAdaptorAlreadySet.selector);
        vm.prank(PRIVILEGED);
        controller.setAdaptor(replacement);
        assertEq(controller.adaptor(), address(adaptor));
    }

    function test_HotWalletCanResolveButCannotFinalise() public {
        bytes32 questionId = market.questionId();
        bytes32 finaliserRole = adaptor.FINALISER_ROLE();
        vm.warp(controller.getOutcomeEnd(questionId));
        _resolve(market, YES);
        vm.warp(block.timestamp + DISPUTE_WINDOW);

        _expectDenied(creator, finaliserRole);
        adaptor.finalise(questionId);
        assertFalse(controller.isFinalised(questionId));
        _finalise(market, YES);
        assertTrue(controller.isFinalised(questionId));
    }

    function test_NativeValueIsRejectedByProxiesAndImplementations() public {
        address badge = address(new KismetBadge(PRIVILEGED, makeAddr("badgeSigner")));
        address[8] memory targets = [
            address(controller),
            address(kismetRouter),
            address(market),
            address(adaptor),
            badge,
            address(disputes),
            _implementation(address(controller)),
            _implementation(address(kismetRouter))
        ];

        vm.deal(alice, 1 ether);
        for (uint256 i; i < targets.length; ++i) {
            address target = targets[i];
            assertGt(target.code.length, 0);
            uint256 nativeBefore = target.balance;
            vm.prank(alice);
            (bool receiveOk,) = target.call{value: 1}("");
            vm.prank(alice);
            (bool fallbackOk,) = target.call{value: 1}(hex"ffffffff");
            assertFalse(receiveOk, "native receive");
            assertFalse(fallbackOk, "payable fallback");
            assertEq(target.balance, nativeBefore);
        }
        assertEq(alice.balance, 1 ether);
    }

    function test_ProxyImplementationsCannotBeInitialised() public {
        FTControllerV2 controllerImpl = FTControllerV2(_implementation(address(controller)));
        KismetRouter routerImpl = KismetRouter(_implementation(address(kismetRouter)));
        vm.expectRevert(Initializable.InvalidInitialization.selector);
        controllerImpl.initialize(creator, treasury, DEFAULT_FEE, 1 days);
        vm.expectRevert(Initializable.InvalidInitialization.selector);
        routerImpl.initialize(creator, integrator, 1 days);
    }

    function test_PauseBlocksTradingAtomicallyAndUnpauserRestoresIt() public {
        _buyWithCollateral(market, alice, YES, BUDGET, 1, "");
        uint256 held = market.balanceOf(alice, YES);
        _expectDenied(creator, GUARDIAN_ROLE);
        controller.pause();
        vm.prank(PRIVILEGED);
        controller.pause();
        assertTrue(controller.isPaused());

        bytes32 financials = _financialState(market);
        bytes32 state = _marketState(market);
        vm.expectRevert(Errors.MarketPaused.selector);
        _buyWithCollateral(market, alice, YES, BUDGET, 1, "");
        assertEq(_financialState(market), financials);
        assertEq(_marketState(market), state);

        vm.expectRevert(Errors.MarketPaused.selector);
        _sellOt(market, alice, YES, held, 1);
        assertEq(_financialState(market), financials);
        assertEq(_marketState(market), state);

        _expectDenied(creator, UNPAUSER_ROLE);
        controller.unpause();
        vm.prank(PRIVILEGED);
        controller.unpause();
        assertFalse(controller.isPaused());

        uint256 beforeSell = usdc.balanceOf(alice);
        _sellOt(market, alice, YES, held, 1);
        assertGt(usdc.balanceOf(alice), beforeSell);
        assertEq(market.balanceOf(alice, YES), 0);
        _buyWithCollateral(market, alice, YES, BUDGET, 1, "");
        assertGt(market.balanceOf(alice, YES), 0);
    }

    function test_PausedMarketsCanResolveCorrectFinaliseAndSettleTimeout() public {
        FTMarketV2 timedOut = _openMarket(usdc, "Paused timeout market", DEFAULT_SEED);
        bytes32 questionId = market.questionId();
        bytes32 timeoutId = timedOut.questionId();
        _buyWithCollateral(market, alice, YES, BUDGET, 1, "");
        uint256 held = market.balanceOf(alice, YES);

        vm.prank(PRIVILEGED);
        controller.pause();
        vm.warp(controller.getOutcomeEnd(questionId));
        _resolve(market, NO);
        _resolve(market, YES);
        assertEq(adaptor.correctionCount(questionId), 1);
        vm.warp(block.timestamp + DISPUTE_WINDOW);
        _finalise(market, YES);
        assertTrue(controller.isFinalised(questionId));

        vm.warp(controller.getOutcomeEnd(timeoutId) + TIMEOUT_PERIOD);
        vm.prank(bob);
        adaptor.settleTimeout(timeoutId);
        assertTrue(controller.isFinalised(timeoutId));
        assertEq(controller.getOutcomeAnswer(timeoutId), YES | NO);
        assertTrue(controller.isPaused());

        bytes32 financials = _financialState(market);
        bytes32 state = _marketState(market);
        vm.expectRevert(Errors.MarketPaused.selector);
        _claim(market, alice, YES, held);
        assertEq(_financialState(market), financials);
        assertEq(_marketState(market), state);

        vm.prank(PRIVILEGED);
        controller.unpause();
        assertGt(_claim(market, alice, YES, held), 0);
        assertEq(market.balanceOf(alice, YES), 0);
    }

    function _assertRoleAssignment(IAccessControl target, bytes32 role, address member, address excluded) private view {
        assertTrue(target.hasRole(role, member));
        assertFalse(target.hasRole(role, excluded));
        assertFalse(target.hasRole(role, address(this)));
    }

    function _expectDenied(address caller, bytes32 role) private {
        vm.expectRevert(abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, caller, role));
        vm.prank(caller);
    }
}
