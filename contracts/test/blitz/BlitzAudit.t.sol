// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {BlitzFixture} from "./BlitzFixture.sol";
import {KismetBlitz} from "../../src/kismet/blitz/KismetBlitz.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

contract FeeChargingCollateral is ERC20 {
    constructor(address recipient) ERC20("Fee USDC", "fUSDC") {
        _mint(recipient, 10 * 1e6);
    }

    function _update(address from, address to, uint256 amount) internal override {
        if (from != address(0) && to != address(0) && amount != 0) {
            super._update(from, address(0), 1);
            --amount;
        }
        super._update(from, to, amount);
    }
}

contract BlitzAuditTest is BlitzFixture {
    function test_RejectsExpiredGenesisAtExactNextMinute() public {
        vm.warp(GENESIS + 60);
        vm.expectRevert(KismetBlitz.InvalidConfig.selector);
        new KismetBlitz(_config(GENESIS));
    }

    function test_NoCounterpartyEmitsOnlyRoundVoidedAndRefundsImmediately() public {
        _bet(ALICE, 0, 0, USDC);
        vm.expectEmit(true, true, false, true, address(blitz));
        emit KismetBlitz.RoundVoided(0, KismetBlitz.VoidReason.NoCounterparty, bytes32(0));
        vm.recordLogs();
        _settleAt(0, SIGNER_KEY);
        assertEq(vm.getRecordedLogs().length, 1);
        assertEq(_claim(ALICE, 0), USDC);
    }

    function test_ClaimDelayConfigBounds() public {
        KismetBlitz.DeploymentConfig memory config = _config(GENESIS);
        config.claimDelay = 9;
        vm.expectRevert(KismetBlitz.InvalidConfig.selector);
        new KismetBlitz(config);
        config.claimDelay = 1 days + 1;
        vm.expectRevert(KismetBlitz.InvalidConfig.selector);
        new KismetBlitz(config);
        config.claimDelay = 1 days;
        assertEq((new KismetBlitz(config)).CLAIM_DELAY(), 1 days);
    }

    function test_ClaimWaitDoesNotLockSettlementAndEvidenceStillVoids() public {
        _competing(0);
        (KismetBlitz.Snapshot memory start, KismetBlitz.Snapshot memory end) = _pair(0);
        bytes memory sigStart = _sig(start, SIGNER_KEY);
        bytes memory sigEnd = _sig(end, SIGNER_KEY);
        vm.warp(end.t + 10);
        vm.expectEmit(true, false, false, true, address(blitz));
        emit KismetBlitz.RoundSettled(
            0, start.prices, end.prices, 1, 30 * USDC, 480_000, start.evidenceHash, end.evidenceHash
        );
        vm.prank(ALICE);
        assertEq(blitz.settleAndClaim(0, start, end, sigStart, sigEnd), 0);
        assertEq(uint8(blitz.roundInfo(0).status), uint8(KismetBlitz.Status.Settled));
        vm.warp(end.t + CLAIM_DELAY - 1);
        assertEq(_claim(ALICE, 0), 0);
        assertFalse(blitz.roundInfo(0).claimStarted);
        assertFalse(blitz.positionInfo(0, ALICE).claimed);
        assertEq(blitz.protocolFeesWithdrawable(), 0);

        KismetBlitz.Snapshot memory alternative = _snap(end.t, [uint256(120), 110, 90]);
        blitz.proveEquivocation(end.t, end, sigEnd, alternative, _sig(alternative, SIGNER_KEY));
        assertEq(_claim(ALICE, 0), 10 * USDC);
        assertEq(_claim(BOB, 0), 20 * USDC);
        assertEq(blitz.feesAccrued(), 0);
    }

    function test_AtClaimBoundaryFeesReleaseThenClaimAndEvidenceCannotReversePayout() public {
        _bet(ALICE, 0, 0, USDC);
        _bet(BOB, 0, 0, 2 * USDC);
        _bet(CAROL, 0, 1, 4 * USDC + 1);
        _settleAt(0, SIGNER_KEY);
        _openPayouts(0);
        vm.expectEmit(true, false, false, true, address(blitz));
        emit KismetBlitz.FeesReleased(0, 70_000, 42_000, false);
        vm.expectEmit(true, true, false, true, address(blitz));
        emit KismetBlitz.Claimed(0, ALICE, 2_296_000, false);
        assertEq(_claim(ALICE, 0), 2_296_000);
        vm.expectEmit(false, false, false, true, address(blitz));
        emit KismetBlitz.FeesWithdrawn(70_000, 42_000);
        blitz.withdrawFees();
        assertEq(blitz.feesAccrued(), 0);

        (, KismetBlitz.Snapshot memory end) = _pair(0);
        KismetBlitz.VoidSnapshot memory invalid = KismetBlitz.VoidSnapshot(end.t, bytes32(uint256(17)));
        blitz.voidSnapshot(invalid, _voidSig(invalid));
        blitz.proveMixedEquivocation(end.t, end, _sig(end, SIGNER_KEY), invalid, _voidSig(invalid));
        assertTrue(blitz.quarantinedSigners(vm.addr(SIGNER_KEY)));
        assertEq(uint8(blitz.roundInfo(0).status), uint8(KismetBlitz.Status.Settled));

        vm.expectEmit(true, false, false, true, address(blitz));
        emit KismetBlitz.FeesReleased(0, 0, 1, true);
        vm.expectEmit(true, true, false, true, address(blitz));
        emit KismetBlitz.Claimed(0, BOB, 4_592_000, false);
        assertEq(_claim(BOB, 0), 4_592_000);
        assertEq(_claim(CAROL, 0), 0);
        assertEq(blitz.feesAccrued(), 1);
        _assertSolvent();
    }

    function test_BatchClaimSkipsWaitingPayoutButPaysRefundWithoutDelay() public {
        _competing(0);
        vm.warp(GENESIS + 60);
        _competing(1);
        vm.prank(GUARDIAN);
        blitz.guardianVoid(1);
        _settleAt(0, SIGNER_KEY);
        uint256[] memory ids = new uint256[](2);
        ids[1] = 1;
        vm.prank(ALICE);
        assertEq(blitz.claim(ids), 10 * USDC);
        assertFalse(blitz.positionInfo(0, ALICE).claimed);
        _openPayouts(0);
        vm.prank(ALICE);
        assertEq(blitz.claim(ids), 29_520_000);
    }

    function test_QuarantinedPendingRoundsRefundThroughAllEntrypointsWhilePaused() public {
        _competing(0);
        vm.warp(GENESIS + 60);
        _competing(1);
        vm.warp(GENESIS + 120);
        _competing(2);
        (, uint64 boundary,) = _time(0);
        _provePair(boundary, SIGNER_KEY);
        assertEq(uint8(blitz.roundInfo(1).status), uint8(KismetBlitz.Status.Pending));
        vm.expectRevert(KismetBlitz.SignerQuarantined.selector);
        _bet(CAROL, 2, 2, USDC);
        vm.prank(SAFE);
        vm.expectRevert(KismetBlitz.SignerQuarantined.selector);
        blitz.rotateSigner(vm.addr(SIGNER_KEY));
        vm.prank(GUARDIAN);
        blitz.pause();

        vm.expectEmit(true, true, false, true, address(blitz));
        emit KismetBlitz.RoundVoided(1, KismetBlitz.VoidReason.SignerQuarantined, bytes32(0));
        blitz.markRefund(1);
        assertEq(_claim(ALICE, 1), 10 * USDC);
        (KismetBlitz.Snapshot memory start, KismetBlitz.Snapshot memory end) = _pair(2);
        vm.expectEmit(true, true, false, true, address(blitz));
        emit KismetBlitz.RoundVoided(2, KismetBlitz.VoidReason.SignerQuarantined, bytes32(0));
        vm.expectEmit(true, true, false, true, address(blitz));
        emit KismetBlitz.Claimed(2, BOB, 20 * USDC, true);
        vm.prank(BOB);
        assertEq(blitz.settleAndClaim(2, start, end, "", ""), 20 * USDC);
        assertEq(_claim(ALICE, 2), 10 * USDC);
    }

    function test_ClaimAutomaticallyRefundsUnrelatedQuarantinedPendingRound() public {
        _competing(0);
        vm.warp(GENESIS + 60);
        _competing(1);
        (, uint64 boundary,) = _time(0);
        vm.warp(boundary + 10);
        _provePair(boundary, SIGNER_KEY);
        assertEq(_claim(ALICE, 1), 10 * USDC);
        assertEq(uint8(blitz.roundInfo(1).status), uint8(KismetBlitz.Status.Refundable));
    }

    function test_PausedPendingSettleAndClaimRevertsBeforeTimeoutAndRefundsAtTimeout() public {
        _competing(0);
        (KismetBlitz.Snapshot memory start, KismetBlitz.Snapshot memory end) = _pair(0);
        vm.warp(end.t + 10);
        vm.expectEmit(false, false, false, true, address(blitz));
        emit Pausable.Paused(GUARDIAN);
        vm.prank(GUARDIAN);
        blitz.pause();
        vm.prank(ALICE);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        blitz.settleAndClaim(0, start, end, "", "");
        assertEq(uint8(blitz.roundInfo(0).status), uint8(KismetBlitz.Status.Pending));

        vm.warp(end.t + 6 hours);
        vm.expectEmit(true, true, false, true, address(blitz));
        emit KismetBlitz.RoundVoided(0, KismetBlitz.VoidReason.Timeout, bytes32(0));
        vm.expectEmit(true, true, false, true, address(blitz));
        emit KismetBlitz.Claimed(0, ALICE, 10 * USDC, true);
        vm.prank(ALICE);
        assertEq(blitz.settleAndClaim(0, start, end, "", ""), 10 * USDC);
        vm.expectEmit(false, false, false, true, address(blitz));
        emit Pausable.Unpaused(SAFE);
        vm.prank(SAFE);
        blitz.unpause();
    }

    function test_GuardianVoidsOpenRoundAndFurtherBetsRevert() public {
        vm.expectEmit(true, true, true, true, address(blitz));
        emit KismetBlitz.BetPlaced(0, ALICE, 0, USDC);
        _bet(ALICE, 0, 0, USDC);
        vm.expectEmit(true, true, false, true, address(blitz));
        emit KismetBlitz.RoundVoided(0, KismetBlitz.VoidReason.Guardian, bytes32(0));
        vm.prank(GUARDIAN);
        blitz.guardianVoid(0);
        vm.expectRevert(KismetBlitz.InvalidRoundState.selector);
        _bet(BOB, 0, 1, USDC);
        assertEq(_claim(ALICE, 0), USDC);
    }

    function test_EmptyBoundaryAndOutOfRangePriceQuarantineWithSortedSignerScopedDeduplication() public {
        (, uint64 boundary,) = _time(5);
        vm.warp(boundary + 10);
        KismetBlitz.Snapshot memory a = _snap(boundary, [uint256(0), 100, 100]);
        KismetBlitz.Snapshot memory b = _snap(boundary, [PRICE_LIMIT + 1, 100, 100]);
        bytes32 low = blitz.snapshotDigest(a);
        bytes32 high = blitz.snapshotDigest(b);
        if (low > high) (low, high) = (high, low);
        address signer = vm.addr(SIGNER_KEY);
        vm.expectEmit(true, true, false, true, address(blitz));
        emit KismetBlitz.EquivocationProved(boundary, signer, low, high);
        vm.expectEmit(true, true, false, true, address(blitz));
        emit KismetBlitz.SignerQuarantinedAt(signer, boundary);
        blitz.proveEquivocation(boundary, a, _sig(a, SIGNER_KEY), b, _sig(b, SIGNER_KEY));
        vm.recordLogs();
        blitz.proveEquivocation(boundary, b, _sig(b, SIGNER_KEY), a, _sig(a, SIGNER_KEY));
        assertEq(vm.getRecordedLogs().length, 0);
        assertTrue(blitz.quarantinedSigners(signer));
        assertEq(blitz.outstanding(), 0);

        blitz.proveEquivocation(boundary, a, _sig(a, NEW_SIGNER_KEY), b, _sig(b, NEW_SIGNER_KEY));
        assertTrue(blitz.quarantinedSigners(vm.addr(NEW_SIGNER_KEY)));
    }

    function test_MixedEquivocationVoidsMatchingRoundsAndEmitsInOrder() public {
        _competing(0);
        vm.warp(GENESIS + 60);
        _competing(1);
        _settleAt(0, SIGNER_KEY);
        (, KismetBlitz.Snapshot memory end) = _pair(0);
        KismetBlitz.VoidSnapshot memory invalid = KismetBlitz.VoidSnapshot(end.t, end.evidenceHash);
        bytes memory signedVoid = _voidSig(invalid);
        bytes memory signedEnd = _sig(end, SIGNER_KEY);
        vm.expectRevert(KismetBlitz.InvalidSnapshotTime.selector);
        blitz.proveMixedEquivocation(end.t + 1, end, signedEnd, invalid, signedVoid);
        vm.expectRevert(KismetBlitz.InvalidEquivocation.selector);
        blitz.proveMixedEquivocation(end.t, end, signedEnd, invalid, _voidSig(invalid, NEW_SIGNER_KEY));

        bytes32 low = blitz.snapshotDigest(end);
        bytes32 high = blitz.voidSnapshotDigest(invalid);
        if (low > high) (low, high) = (high, low);
        bytes32 evidence = keccak256(abi.encode(low, high));
        address signer = vm.addr(SIGNER_KEY);
        vm.expectEmit(true, true, false, true, address(blitz));
        emit KismetBlitz.RoundVoided(1, KismetBlitz.VoidReason.Equivocation, evidence);
        vm.expectEmit(true, true, false, true, address(blitz));
        emit KismetBlitz.RoundVoided(0, KismetBlitz.VoidReason.Equivocation, evidence);
        vm.expectEmit(true, true, false, true, address(blitz));
        emit KismetBlitz.EquivocationProved(end.t, signer, low, high);
        vm.expectEmit(true, true, false, true, address(blitz));
        emit KismetBlitz.SignerQuarantinedAt(signer, end.t);
        blitz.proveMixedEquivocation(end.t, end, signedEnd, invalid, signedVoid);
        assertEq(_claim(ALICE, 0), 10 * USDC);
        assertEq(_claim(BOB, 1), 20 * USDC);
        assertEq(blitz.feesAccrued(), 0);
    }

    function test_RejectsHighSAndCompactSignaturesWithoutChangingRound() public {
        _competing(0);
        (KismetBlitz.Snapshot memory start, KismetBlitz.Snapshot memory end) = _pair(0);
        vm.warp(end.t + 10);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(SIGNER_KEY, blitz.snapshotDigest(start));
        uint256 order = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
        bytes memory highS = abi.encodePacked(r, bytes32(order - uint256(s)), uint8(55 - v));
        bytes memory compact = abi.encodePacked(r, bytes32(uint256(s) | (uint256(v - 27) << 255)));
        bytes memory sigEnd = _sig(end, SIGNER_KEY);
        vm.expectRevert(KismetBlitz.InvalidSignature.selector);
        blitz.settle(0, start, end, highS, sigEnd);
        vm.expectRevert(KismetBlitz.InvalidSignature.selector);
        blitz.settle(0, start, end, compact, sigEnd);
        assertEq(uint8(blitz.roundInfo(0).status), uint8(KismetBlitz.Status.Pending));
    }

    function test_FeeChargingCollateralRevertsAndRollsBackBet() public {
        FeeChargingCollateral token = new FeeChargingCollateral(ALICE);
        KismetBlitz.DeploymentConfig memory config = _config(GENESIS);
        config.usdc = token;
        blitz = new KismetBlitz(config);
        vm.prank(ALICE);
        token.approve(address(blitz), USDC);
        vm.expectRevert(KismetBlitz.IncorrectCollateralReceived.selector);
        _bet(ALICE, 0, 0, USDC);
        assertEq(blitz.outstanding(), 0);
        assertEq(token.balanceOf(address(blitz)), 0);
        assertEq(uint8(blitz.roundInfo(0).status), uint8(KismetBlitz.Status.Empty));
    }

    function test_ZeroFeeDustIsReleasedToProtocol() public {
        vm.prank(SAFE);
        blitz.setParams(0, 0, USDC, 50 * USDC, 1_000 * USDC, 500 * USDC);
        vm.warp(GENESIS + 60);
        _bet(ALICE, 1, 0, USDC);
        _bet(BOB, 1, 0, 2 * USDC);
        _bet(CAROL, 1, 1, 4 * USDC + 1);
        _settleAt(1, SIGNER_KEY);
        _openPayouts(1);
        assertEq(_claim(ALICE, 1), 2_333_333);
        vm.expectEmit(true, false, false, true, address(blitz));
        emit KismetBlitz.FeesReleased(1, 1, 0, true);
        assertEq(_claim(BOB, 1), 4_666_667);
        assertEq(blitz.protocolFeesWithdrawable(), 1);
        assertEq(blitz.integratorFeesWithdrawable(), 0);
    }

    function test_PreGenesisChangesApplyAtRoundZeroAndMergeWithSignerRotation() public {
        vm.warp(GENESIS - 1);
        blitz = new KismetBlitz(_config(GENESIS));
        _fund(ALICE);
        address signer = vm.addr(NEW_SIGNER_KEY);
        vm.expectEmit(true, false, false, true, address(blitz));
        emit KismetBlitz.ParamsUpdated(0, 200, 50, USDC, 2 * USDC, 4 * USDC, 3 * USDC);
        vm.prank(SAFE);
        blitz.setParams(200, 50, USDC, 2 * USDC, 4 * USDC, 3 * USDC);
        vm.expectEmit(true, true, true, true, address(blitz));
        emit KismetBlitz.SignerRotated(vm.addr(SIGNER_KEY), signer, 0);
        vm.prank(SAFE);
        blitz.rotateSigner(signer);
        vm.prank(SAFE);
        blitz.setParams(200, 0, USDC, 2 * USDC, 4 * USDC, 2 * USDC);
        vm.warp(GENESIS);
        _bet(ALICE, 0, 0, USDC);
        assertEq(blitz.roundInfo(0).params.signer, signer);
        assertEq(blitz.roundInfo(0).params.integratorBps, 0);
        assertEq(blitz.roundInfo(0).params.maxOutcomePool, 2 * USDC);
    }

    function test_OutcomeLimitLeavesCapacityForOtherResultsAndUpdatesOnlyFutureRounds() public {
        for (uint160 i; i < 10; ++i) {
            address user = address(1000 + i);
            _fund(user);
            _bet(user, 0, 0, 50 * USDC);
        }
        vm.prank(SAFE);
        blitz.setParams(100, 60, USDC, 50 * USDC, 1000 * USDC, 20 * USDC);
        vm.expectRevert(KismetBlitz.OutcomeLimitExceeded.selector);
        _bet(ALICE, 0, 0, USDC);
        _bet(ALICE, 0, 1, 50 * USDC);
        assertEq(blitz.roundInfo(0).total, 550 * USDC);
        assertEq(blitz.roundInfo(0).params.maxOutcomePool, 500 * USDC);
        vm.warp(GENESIS + 60);
        _bet(ALICE, 1, 0, 20 * USDC);
        vm.expectRevert(KismetBlitz.OutcomeLimitExceeded.selector);
        _bet(BOB, 1, 0, USDC);
        _bet(BOB, 1, 1, USDC);
    }

    function test_UpdatesWithinOneRoundKeepCurrentSnapshotAndMergeForNextRound() public {
        address signer = vm.addr(NEW_SIGNER_KEY);
        vm.startPrank(SAFE);
        blitz.setParams(200, 50, USDC, 2 * USDC, 4 * USDC, 3 * USDC);
        blitz.rotateSigner(signer);
        blitz.setParams(500, 0, USDC, 2 * USDC, 4 * USDC, 2 * USDC);
        vm.stopPrank();
        (uint256 effective, KismetBlitz.Params memory pending) = blitz.scheduledParams();
        assertEq(effective, 1);
        assertEq(pending.signer, signer);
        assertEq(pending.protocolBps, 500);
        assertEq(pending.maxOutcomePool, 2 * USDC);
        _competing(0);
        assertEq(blitz.roundInfo(0).params.signer, vm.addr(SIGNER_KEY));
        assertEq(blitz.roundInfo(0).params.maxOutcomePool, 500 * USDC);
        vm.warp(GENESIS + 60);
        _bet(BOB, 1, 0, USDC);
        assertEq(abi.encode(blitz.roundInfo(1).params), abi.encode(pending));
    }

    function test_MinimumStakeGuaranteesPositivePayoutAtMaxFee() public {
        vm.startPrank(SAFE);
        vm.expectRevert(KismetBlitz.InvalidConfig.selector);
        blitz.setParams(500, 0, 9_999, 50 * USDC, 1000 * USDC, 500 * USDC);
        blitz.setParams(500, 0, 10_000, 50 * USDC, 1000 * USDC, 500 * USDC);
        vm.stopPrank();
        vm.warp(GENESIS + 60);
        _bet(ALICE, 1, 0, 10_000);
        _bet(BOB, 1, 0, 50 * USDC);
        _bet(CAROL, 1, 1, 10_000);
        _settleAt(1, SIGNER_KEY);
        _openPayouts(1);
        assertGe(_claim(ALICE, 1), 9_500);
    }

    function test_HugeAndEmptyRoundIdsAreSkippedInClaim() public {
        uint256[] memory ids = new uint256[](2);
        ids[0] = type(uint256).max;
        ids[1] = 1e30;
        vm.prank(ALICE);
        assertEq(blitz.claim(ids), 0);
    }

    function _provePair(uint64 t, uint256 key) private {
        KismetBlitz.Snapshot memory a = _snap(t, [uint256(100), 100, 100]);
        KismetBlitz.Snapshot memory b = _snap(t, [uint256(110), 100, 100]);
        blitz.proveEquivocation(t, a, _sig(a, key), b, _sig(b, key));
    }
}
