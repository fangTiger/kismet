// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ITransparentUpgradeableProxy, ProxyAdmin} from "@openzeppelin/contracts/proxy/transparent/ProxyAdmin.sol";
import {SSTORE2} from "@solady/utils/SSTORE2.sol";
import {SlotDerivation} from "@openzeppelin/contracts/utils/SlotDerivation.sol";
import {FTControllerV2} from "@ft/src/controllerv2/FTControllerV2.sol";
import {Registry} from "@ft/src/controllerv2/Registry.sol";
import {FTMarketV2} from "@ft/src/FTMarketV2.sol";
import {Errors} from "@ft/lib/Errors.sol";
import {KismetAdaptor} from "../../src/kismet/KismetAdaptor.sol";
import {GovernanceFixture} from "../utils/GovernanceFixture.sol";

/// @dev 仅用于升级演练，复用原判定规则，并沿用继承的存储布局。
contract ControllerRescueV2 is FTControllerV2 {
    bytes32 private immutable _RESCUE_QUESTION;
    uint256 private immutable _DISPUTE_WINDOW;
    uint256 private _rescueResolvedAt;

    error WrongRescueQuestion();
    error RescueAlreadyStarted();
    error RescueWindowOpen();

    constructor(bytes32 questionId, uint256 disputeWindow, address marketCodeStore)
        FTControllerV2(SSTORE2.read(marketCodeStore))
    {
        _RESCUE_QUESTION = questionId;
        _DISPUTE_WINDOW = disputeWindow;
    }

    function rescueResolve(bytes32 questionId, uint256 answer) external onlyRole(DEFAULT_ADMIN_ROLE) nonReentrant {
        if (questionId != _RESCUE_QUESTION) revert WrongRescueQuestion();
        if (_rescueResolvedAt != 0) revert RescueAlreadyStarted();
        Registry.resolveOutcome(questionId, answer);
        _rescueResolvedAt = block.timestamp;
    }

    function rescueFinalise(bytes32 questionId, uint256 answer) external onlyRole(DEFAULT_ADMIN_ROLE) nonReentrant {
        if (questionId != _RESCUE_QUESTION) revert WrongRescueQuestion();
        if (_rescueResolvedAt == 0 || block.timestamp < _rescueResolvedAt + _DISPUTE_WINDOW) {
            revert RescueWindowOpen();
        }
        Registry.finaliseOutcome(questionId, answer);
    }
}

contract ControllerRescueTest is GovernanceFixture {
    error SimulatedAdaptorFailure();

    FTMarketV2 private stuck;
    FTMarketV2 private unaffected;

    struct UpgradeSnapshot {
        bytes32 stuckState;
        bytes32 stuckFinancials;
        bytes32 unaffectedState;
        bytes32 unaffectedFinancials;
        bytes32 governanceSlots;
    }

    function setUp() public override {
        super.setUp();
        stuck = _openMarket(usdc, "Stuck question", DEFAULT_SEED);
        unaffected = _openMarket(usdc, "Independent question", DEFAULT_SEED);
        _fundTrader(usdc, stuck, alice);
        _fundTrader(usdc, unaffected, bob);
        vm.prank(PRIVILEGED);
        controller.setFeeRateOverride(address(unaffected), DEFAULT_FEE / 2, true);
        _buyWithCollateral(stuck, alice, YES, 100e6, 1, "");
        _buyWithCollateral(unaffected, bob, NO, 80e6, 1, "");
    }

    function test_ColdAdminUpgradesAndRecoversOnlyTheStuckQuestion() public {
        bytes32 stuckId = stuck.questionId();
        bytes32 unaffectedId = unaffected.questionId();
        _strandQuestion(stuckId);
        _resolve(unaffected, NO);

        vm.prank(PRIVILEGED);
        controller.pause();
        UpgradeSnapshot memory beforeUpgrade = UpgradeSnapshot({
            stuckState: _marketState(stuck),
            stuckFinancials: _financialState(stuck),
            unaffectedState: _marketState(unaffected),
            unaffectedFinancials: _financialState(unaffected),
            governanceSlots: _governanceSlots()
        });
        ControllerRescueV2 rescued = _upgradeController(stuckId);
        assertEq(_marketState(stuck), beforeUpgrade.stuckState);
        assertEq(_financialState(stuck), beforeUpgrade.stuckFinancials);
        _assertUnaffected(beforeUpgrade);

        _assertRescuePermissions(rescued, stuckId, unaffectedId);
        vm.prank(PRIVILEGED);
        rescued.rescueResolve(stuckId, YES);
        assertEq(controller.getOutcomeAnswer(stuckId), YES);
        assertFalse(controller.isFinalised(stuckId));
        vm.expectRevert(ControllerRescueV2.RescueWindowOpen.selector);
        vm.prank(PRIVILEGED);
        rescued.rescueFinalise(stuckId, YES);

        vm.warp(block.timestamp + DISPUTE_WINDOW);
        vm.prank(PRIVILEGED);
        rescued.rescueFinalise(stuckId, YES);
        assertTrue(controller.isFinalised(stuckId));
        assertEq(_financialState(stuck), beforeUpgrade.stuckFinancials);
        _assertUnaffected(beforeUpgrade);

        _finalise(unaffected, NO);
        assertTrue(controller.isFinalised(unaffectedId));
        vm.prank(PRIVILEGED);
        controller.unpause();

        uint256 unaffectedBalance = usdc.balanceOf(address(unaffected));
        uint256 unaffectedPool = unaffected.totalMarketCap();
        uint256 held = stuck.balanceOf(alice, YES);
        assertGt(_claim(stuck, alice, YES, held), 0);
        assertGt(_claim(stuck, treasury, YES, DEFAULT_SEED), 0);
        assertEq(stuck.totalMarketCap(), 0);
        assertEq(usdc.balanceOf(address(stuck)), 0);
        assertEq(unaffected.totalMarketCap(), unaffectedPool);
        assertEq(usdc.balanceOf(address(unaffected)), unaffectedBalance);
        assertGt(_claim(unaffected, bob, NO, unaffected.balanceOf(bob, NO)), 0);
    }

    function _strandQuestion(bytes32 questionId) private {
        // 按题目选择性模拟 Adaptor 故障，其他题目继续走真实判定路径。
        bytes memory failure = abi.encodeWithSelector(SimulatedAdaptorFailure.selector);
        vm.mockCallRevert(address(adaptor), abi.encodePacked(KismetAdaptor.resolve.selector, questionId), failure);
        vm.mockCallRevert(address(adaptor), abi.encodeCall(KismetAdaptor.settleTimeout, (questionId)), failure);
        uint256 deadline = controller.getOutcomeEnd(questionId);
        vm.warp(deadline);

        vm.prank(creator);
        (bool resolved, bytes memory resolveError) =
            address(adaptor).call(abi.encodeCall(KismetAdaptor.resolve, (questionId, YES, "evidence")));
        assertFalse(resolved);
        assertEq(resolveError, failure);
        vm.expectRevert(Errors.RegistryNotResolved.selector);
        vm.prank(PRIVILEGED);
        adaptor.finalise(questionId);
        vm.warp(deadline + TIMEOUT_PERIOD);
        vm.prank(bob);
        (bool timedOut, bytes memory timeoutError) =
            address(adaptor).call(abi.encodeCall(KismetAdaptor.settleTimeout, (questionId)));
        assertFalse(timedOut);
        assertEq(timeoutError, failure);
        assertEq(controller.getOutcomeAnswer(questionId), 0);
        assertFalse(controller.isFinalised(questionId));
    }

    function _upgradeController(bytes32 questionId) private returns (ControllerRescueV2) {
        address implBefore = _implementation(address(controller));
        ControllerRescueV2 rescueImpl =
            new ControllerRescueV2(questionId, DISPUTE_WINDOW, controller.FTMARKET_INIT_CODE_STORE());
        ProxyAdmin proxyAdmin = _proxyAdmin(address(controller));
        ITransparentUpgradeableProxy proxy = ITransparentUpgradeableProxy(address(controller));

        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, creator));
        vm.prank(creator);
        proxyAdmin.upgradeAndCall(proxy, address(rescueImpl), "");
        assertEq(_implementation(address(controller)), implBefore);
        vm.prank(PRIVILEGED);
        proxyAdmin.upgradeAndCall(proxy, address(rescueImpl), "");
        assertEq(_implementation(address(controller)), address(rescueImpl));
        assertEq(proxyAdmin.owner(), PRIVILEGED);
        return ControllerRescueV2(address(controller));
    }

    function _assertRescuePermissions(ControllerRescueV2 rescued, bytes32 stuckId, bytes32 unaffectedId) private {
        bytes memory denied =
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, creator, ADMIN_ROLE);
        vm.expectRevert(denied);
        vm.prank(creator);
        rescued.rescueResolve(stuckId, YES);
        vm.expectRevert(denied);
        vm.prank(creator);
        rescued.rescueFinalise(stuckId, YES);
        vm.expectRevert(ControllerRescueV2.WrongRescueQuestion.selector);
        vm.prank(PRIVILEGED);
        rescued.rescueResolve(unaffectedId, YES);
        vm.expectRevert(ControllerRescueV2.WrongRescueQuestion.selector);
        vm.prank(PRIVILEGED);
        rescued.rescueFinalise(unaffectedId, NO);
    }

    function _assertUnaffected(UpgradeSnapshot memory snapshot) private view {
        assertEq(_marketState(unaffected), snapshot.unaffectedState);
        assertEq(_financialState(unaffected), snapshot.unaffectedFinancials);
        assertEq(_governanceSlots(), snapshot.governanceSlots);
        assertTrue(controller.isPaused());
        assertEq(controller.defaultAdmin(), PRIVILEGED);
        assertTrue(controller.hasRole(OPERATOR_ROLE, PRIVILEGED));
        assertEq(controller.adaptor(), address(adaptor));
        assertEq(controller.router(), address(kismetRouter));
        assertTrue(controller.isMarket(address(stuck)));
        assertTrue(controller.isMarket(address(unaffected)));
    }

    function _governanceSlots() private view returns (bytes32) {
        uint256 base = uint256(SlotDerivation.erc7201Slot("fortytwo.storage.Governance"));
        bytes32[6] memory slots;
        for (uint256 i; i < slots.length; ++i) {
            slots[i] = vm.load(address(controller), bytes32(base + i));
        }
        return keccak256(abi.encode(slots));
    }
}
