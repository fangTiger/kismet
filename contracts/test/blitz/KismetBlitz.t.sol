// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {BlitzFixture} from "./BlitzFixture.sol";
import {MockCollateral} from "../utils/MockCollateral.sol";
import {KismetBlitz} from "../../src/kismet/blitz/KismetBlitz.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

contract KismetBlitzTest is BlitzFixture {
    function test_ConstructorAndUtcSchedule() public {
        assertEq(blitz.defaultAdmin(), SAFE);
        assertEq(blitz.defaultAdminDelay(), 1 days);
        assertTrue(blitz.hasRole(blitz.GUARDIAN_ROLE(), GUARDIAN));
        bytes32[3] memory symbols;
        symbols[0] = "BTC";
        symbols[1] = "ETH";
        symbols[2] = "SOL";
        assertEq(abi.encode(blitz.assets()), abi.encode(symbols));
        (uint64 open, uint64 lock, uint64 close) = blitz.roundTimes(0);
        assertEq(open, GENESIS);
        assertEq(lock, GENESIS + 60);
        assertEq(close, GENESIS + 120);

        KismetBlitz.DeploymentConfig memory invalid = _config(GENESIS + 1);
        vm.expectRevert(KismetBlitz.InvalidConfig.selector);
        new KismetBlitz(invalid);
        invalid = _config(GENESIS + 60);
        vm.expectRevert(KismetBlitz.InvalidConfig.selector);
        new KismetBlitz(invalid);
        invalid = _config(GENESIS);
        invalid.priceUpperBound = uint256(1) << 128;
        vm.expectRevert(KismetBlitz.InvalidConfig.selector);
        new KismetBlitz(invalid);
    }

    function test_HalfOpenBetAndStaleRound() public {
        vm.warp(GENESIS - 1);
        vm.expectRevert(KismetBlitz.BettingClosed.selector);
        _bet(ALICE, 0, 0, USDC);
        vm.warp(GENESIS);
        _bet(ALICE, 0, 0, USDC);
        vm.warp(GENESIS + 57);
        _bet(ALICE, 0, 1, USDC);
        vm.warp(GENESIS + 58);
        vm.expectRevert(KismetBlitz.BettingClosed.selector);
        _bet(ALICE, 0, 0, USDC);
        vm.warp(GENESIS + 60);
        vm.expectRevert(KismetBlitz.WrongRound.selector);
        _bet(ALICE, 0, 0, USDC);
        _bet(ALICE, 1, 0, USDC);
        assertEq(blitz.roundInfo(0).total, 2 * USDC);
        assertEq(blitz.roundInfo(1).total, USDC);
    }

    function test_OutcomeAndDefaultLimits() public {
        vm.expectRevert(KismetBlitz.InvalidOutcome.selector);
        _bet(ALICE, 0, 3, USDC);
        vm.expectRevert(KismetBlitz.BelowMinimum.selector);
        _bet(ALICE, 0, 0, USDC - 1);
        _bet(ALICE, 0, 0, 30 * USDC);
        _bet(ALICE, 0, 1, 20 * USDC);
        vm.expectRevert(KismetBlitz.UserLimitExceeded.selector);
        _bet(ALICE, 0, 2, USDC);
        for (uint160 i = 10; i < 29; ++i) {
            address user = address(i + 1000);
            _fund(user);
            _bet(user, 0, i < 19 ? 0 : 2, 50 * USDC);
        }
        vm.expectRevert(KismetBlitz.RoundLimitExceeded.selector);
        _bet(BOB, 0, 0, USDC);
        assertEq(blitz.outstanding(), 1000 * USDC);
        assertEq(blitz.unsettledDeposits(), blitz.outstanding());
    }

    function test_UpdatesOnlyFutureRoundsIncludingAnEmptyCurrentRound() public {
        vm.startPrank(SAFE);
        blitz.setParams(200, 100, 2 * USDC, 5 * USDC, 8 * USDC, 5 * USDC);
        blitz.rotateSigner(vm.addr(NEW_SIGNER_KEY));
        vm.stopPrank();

        _competing(0);
        vm.warp(GENESIS + 60);
        vm.expectRevert(KismetBlitz.BelowMinimum.selector);
        _bet(ALICE, 1, 0, USDC);
        _bet(ALICE, 1, 0, 5 * USDC);
        _bet(BOB, 1, 1, 3 * USDC);
        vm.expectRevert(KismetBlitz.RoundLimitExceeded.selector);
        _bet(CAROL, 1, 2, 2 * USDC);

        _settleAt(0, SIGNER_KEY);
        assertEq(blitz.roundInfo(0).fee, 480_000);
        (KismetBlitz.Snapshot memory start, KismetBlitz.Snapshot memory end) = _pair(1);
        vm.warp(end.t + 10);
        vm.expectRevert(KismetBlitz.InvalidSignature.selector);
        _settle(1, start, end, SIGNER_KEY);
        _settle(1, start, end, NEW_SIGNER_KEY);
        assertEq(blitz.roundInfo(1).fee, 240_000);
    }

    function test_OnlyGovernanceCanChangeParametersAndFeeIsCapped() public {
        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, ALICE, bytes32(0))
        );
        vm.prank(ALICE);
        blitz.setParams(100, 60, USDC, 50 * USDC, 1000 * USDC, 500 * USDC);
        vm.startPrank(SAFE);
        vm.expectRevert(KismetBlitz.InvalidConfig.selector);
        blitz.setParams(499, 2, USDC, 50 * USDC, 1000 * USDC, 500 * USDC);
        vm.expectRevert(KismetBlitz.InvalidConfig.selector);
        blitz.setParams(100, 60, 0, 50 * USDC, 1000 * USDC, 500 * USDC);
        vm.expectRevert(KismetBlitz.InvalidConfig.selector);
        blitz.rotateSigner(address(0));
        blitz.setParams(499, 1, USDC, 50 * USDC, 1000 * USDC, 500 * USDC);
        vm.stopPrank();
    }

    function test_TieAllPricesFallAndUserWinsAcrossOutcomes() public {
        _bet(ALICE, 0, 0, USDC);
        _bet(ALICE, 0, 1, 2 * USDC);
        _bet(BOB, 0, 1, 2 * USDC);
        _bet(CAROL, 0, 2, 5 * USDC);
        (, uint64 lock, uint64 close) = _time(0);
        vm.warp(close + 10);
        _settle(0, _snap(lock, [uint256(100), 200, 100]), _snap(close, [uint256(90), 180, 89]), SIGNER_KEY);
        KismetBlitz.Round memory round = blitz.roundInfo(0);
        assertEq(round.winnerMask, 3);
        assertEq(round.winningStake, 5 * USDC);
        _openPayouts(0);
        assertEq(_claim(ALICE, 0), 5_904_000);
        assertEq(_claim(BOB, 0), 3_936_000);
        assertEq(_claim(CAROL, 0), 0);
    }

    function test_NoWinningBetsAllWinningAndSingleBettorRefundFree() public {
        _bet(ALICE, 0, 1, USDC);
        _bet(BOB, 0, 2, 2 * USDC);
        vm.warp(GENESIS + 60);
        _bet(ALICE, 1, 0, 3 * USDC);
        vm.warp(GENESIS + 120);
        _competing(2);
        _settleAt(0, SIGNER_KEY);
        assertEq(blitz.roundInfo(0).winningStake, 0);
        assertEq(_claim(ALICE, 0), USDC);
        assertEq(_claim(BOB, 0), 2 * USDC);
        _settleAt(1, SIGNER_KEY);
        assertEq(blitz.roundInfo(1).winningStake, 3 * USDC);
        assertEq(_claim(ALICE, 1), 3 * USDC);
        (KismetBlitz.Snapshot memory start, KismetBlitz.Snapshot memory end) = _pair(2);
        end.prices = [uint256(200), 200, 200];
        vm.warp(end.t + 10);
        _settle(2, start, end, SIGNER_KEY);
        assertEq(blitz.roundInfo(2).winnerMask, 7);
        assertEq(_claim(ALICE, 2), 10 * USDC);
        assertEq(_claim(BOB, 2), 20 * USDC);
        assertEq(blitz.feesAccrued(), 0);
        assertEq(blitz.outstanding(), 0);
    }

    function test_SettlementDelayAndTimeoutAreExclusive() public {
        _competing(0);
        vm.warp(GENESIS + 60);
        _competing(1);
        (KismetBlitz.Snapshot memory start, KismetBlitz.Snapshot memory end) = _pair(0);
        vm.warp(end.t + 9);
        vm.expectRevert(KismetBlitz.SettlementClosed.selector);
        _settle(0, start, end, SIGNER_KEY);
        vm.warp(end.t + 6 hours - 1);
        vm.expectRevert(KismetBlitz.RefundUnavailable.selector);
        blitz.markRefund(0);
        _settle(0, start, end, SIGNER_KEY);

        (start, end) = _pair(1);
        vm.warp(end.t + 6 hours);
        vm.expectRevert(KismetBlitz.SettlementClosed.selector);
        _settle(1, start, end, SIGNER_KEY);
        blitz.markRefund(1);
        vm.expectRevert(KismetBlitz.InvalidRoundState.selector);
        _settle(1, start, end, SIGNER_KEY);
        assertEq(_claim(BOB, 1), 20 * USDC);
        assertEq(_claim(ALICE, 0), 29_520_000);
    }

    function test_SignaturesBindChainContractTimestampAndSigner() public {
        _competing(0);
        (KismetBlitz.Snapshot memory start, KismetBlitz.Snapshot memory end) = _pair(0);
        vm.warp(end.t + 10);
        bytes memory sigEnd = _sig(end, SIGNER_KEY);
        bytes memory wrongChain = _sign(SIGNER_KEY, _digest(start, address(blitz), block.chainid + 1));
        bytes memory wrongContract = _sign(SIGNER_KEY, _digest(start, address(0x1234), block.chainid));
        bytes memory wrongSigner = _sig(start, NEW_SIGNER_KEY);

        vm.expectRevert(KismetBlitz.InvalidSignature.selector);
        blitz.settle(0, start, end, wrongChain, sigEnd);
        vm.expectRevert(KismetBlitz.InvalidSignature.selector);
        blitz.settle(0, start, end, wrongContract, sigEnd);
        vm.expectRevert(KismetBlitz.InvalidSignature.selector);
        blitz.settle(0, start, end, wrongSigner, sigEnd);

        ++start.t;
        vm.expectRevert(KismetBlitz.InvalidSnapshotTime.selector);
        _settle(0, start, end, SIGNER_KEY);
        --start.t;
        start.prices[0] = 0;
        vm.expectRevert(KismetBlitz.InvalidPrice.selector);
        _settle(0, start, end, SIGNER_KEY);
        start.prices[0] = PRICE_LIMIT + 1;
        vm.expectRevert(KismetBlitz.InvalidPrice.selector);
        _settle(0, start, end, SIGNER_KEY);
        start.prices[0] = PRICE_LIMIT;
        _settle(0, start, end, SIGNER_KEY);
    }

    function test_SignedVoidReversesFeesAndRefundsBothAffectedRounds() public {
        _competing(0);
        vm.warp(GENESIS + 60);
        _competing(1);
        _settleAt(0, SIGNER_KEY);
        assertEq(blitz.feesAccrued(), 480_000);
        assertEq(_claim(BOB, 0), 0);
        assertFalse(blitz.roundInfo(0).claimStarted);
        KismetBlitz.VoidSnapshot memory invalid = KismetBlitz.VoidSnapshot(GENESIS + 120, keccak256("missing"));
        bytes memory sig = _voidSig(invalid);
        invalid.evidenceHash = keccak256("tampered");
        vm.expectRevert(KismetBlitz.NoAffectedRound.selector);
        blitz.voidSnapshot(invalid, sig);
        invalid.evidenceHash = keccak256("missing");
        vm.prank(GUARDIAN);
        blitz.pause();
        vm.expectEmit(true, true, false, true, address(blitz));
        emit KismetBlitz.RoundVoided(1, KismetBlitz.VoidReason.SignedVoid, invalid.evidenceHash);
        vm.expectEmit(true, true, false, true, address(blitz));
        emit KismetBlitz.RoundVoided(0, KismetBlitz.VoidReason.SignedVoid, invalid.evidenceHash);
        blitz.voidSnapshot(invalid, sig);
        assertEq(blitz.feesAccrued(), 0);
        assertEq(blitz.unsettledDeposits(), 0);
        assertEq(_claim(ALICE, 0), 10 * USDC);
        assertEq(_claim(BOB, 1), 20 * USDC);
        _assertSolvent();
    }

    function test_EquivocationAffectsBothRoundsAndQuarantinesSigner() public {
        _competing(0);
        vm.warp(GENESIS + 60);
        _competing(1);
        vm.warp(GENESIS + 120);
        _competing(2);
        _settleAt(0, SIGNER_KEY);
        (, KismetBlitz.Snapshot memory end) = _pair(0);
        KismetBlitz.Snapshot memory conflict = _snap(end.t, [uint256(90), 190, 90]);
        bytes memory endSig = _sig(end, SIGNER_KEY);
        bytes memory conflictSig = _sig(conflict, SIGNER_KEY);
        bytes memory otherSig = _sig(conflict, NEW_SIGNER_KEY);

        vm.expectRevert(KismetBlitz.InvalidEquivocation.selector);
        blitz.proveEquivocation(end.t, end, endSig, end, endSig);
        vm.expectRevert(KismetBlitz.InvalidEquivocation.selector);
        blitz.proveEquivocation(end.t, end, endSig, conflict, otherSig);

        blitz.proveEquivocation(end.t, end, endSig, conflict, conflictSig);
        assertTrue(blitz.quarantinedSigners(vm.addr(SIGNER_KEY)));
        assertEq(_claim(ALICE, 0), 10 * USDC);
        assertEq(_claim(BOB, 1), 20 * USDC);
        assertEq(blitz.feesAccrued(), 0);
        assertEq(blitz.unsettledDeposits(), 30 * USDC);
        vm.expectRevert(KismetBlitz.InvalidSignature.selector);
        _settleAt(2, SIGNER_KEY);
        vm.prank(SAFE);
        blitz.rotateSigner(vm.addr(NEW_SIGNER_KEY));
        uint256 next = blitz.currentRound() + 1;
        (uint64 open,,) = _time(next);
        vm.warp(open);
        _competing(next);
        _settleAt(next, NEW_SIGNER_KEY);
    }

    function test_ClaimLocksSettledRoundButOtherBoundaryRoundStillVoids() public {
        _competing(0);
        vm.warp(GENESIS + 60);
        _competing(1);
        _settleAt(0, SIGNER_KEY);
        _openPayouts(0);
        assertEq(_claim(ALICE, 0), 29_520_000);
        (, KismetBlitz.Snapshot memory end) = _pair(0);
        KismetBlitz.Snapshot memory conflict = _snap(end.t, end.prices);
        conflict.evidenceHash = bytes32(uint256(2));
        blitz.proveEquivocation(end.t, end, _sig(end, SIGNER_KEY), conflict, _sig(conflict, SIGNER_KEY));
        assertEq(uint8(blitz.roundInfo(0).status), uint8(KismetBlitz.Status.Settled));
        assertEq(_claim(BOB, 0), 0);
        assertEq(_claim(BOB, 1), 20 * USDC);
        assertEq(blitz.feesAccrued(), 480_000);
    }

    function test_VoidAtSharedBoundaryOnlyAffectsMatchingRotatedSigner() public {
        _competing(0);
        vm.prank(SAFE);
        blitz.rotateSigner(vm.addr(NEW_SIGNER_KEY));
        vm.warp(GENESIS + 60);
        _competing(1);
        _settleAt(0, SIGNER_KEY);
        KismetBlitz.VoidSnapshot memory bad = KismetBlitz.VoidSnapshot(GENESIS + 120, keccak256("missing"));
        blitz.voidSnapshot(bad, _voidSig(bad));
        assertEq(_claim(ALICE, 0), 10 * USDC);
        assertEq(uint8(blitz.roundInfo(1).status), uint8(KismetBlitz.Status.Pending));
        _settleAt(1, NEW_SIGNER_KEY);
        _openPayouts(1);
        assertEq(_claim(ALICE, 1), 29_520_000);
    }

    function test_SettleAndClaimIsIdempotentEvenDuringPause() public {
        _competing(0);
        (KismetBlitz.Snapshot memory start, KismetBlitz.Snapshot memory end) = _pair(0);
        _openPayouts(0);
        bytes memory sigStart = _sig(start, SIGNER_KEY);
        bytes memory sigEnd = _sig(end, SIGNER_KEY);
        vm.prank(ALICE);
        assertEq(blitz.settleAndClaim(0, start, end, sigStart, sigEnd), 29_520_000);
        vm.prank(GUARDIAN);
        blitz.pause();
        vm.prank(ALICE);
        assertEq(blitz.settleAndClaim(0, end, start, "", ""), 0);
        assertEq(_claim(BOB, 0), 0);
    }

    function test_PauseAndGuardianVoidLeaveAllExitPathsAvailable() public {
        _competing(0);
        vm.warp(GENESIS + 60);
        _competing(1);
        vm.warp(GENESIS + 120);
        _competing(2);
        _settleAt(0, SIGNER_KEY);
        vm.prank(GUARDIAN);
        blitz.pause();
        vm.expectRevert(Pausable.EnforcedPause.selector);
        _bet(CAROL, 2, 2, USDC);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        _settleAt(1, SIGNER_KEY);
        _openPayouts(0);
        assertEq(_claim(ALICE, 0), 29_520_000);
        vm.prank(GUARDIAN);
        vm.expectRevert(KismetBlitz.InvalidRoundState.selector);
        blitz.guardianVoid(0);
        vm.prank(GUARDIAN);
        blitz.guardianVoid(1);
        assertEq(_claim(ALICE, 1), 10 * USDC);
        (,, uint64 close) = _time(2);
        vm.warp(close + 6 hours);
        assertEq(_claim(BOB, 2), 20 * USDC);
        assertEq(_claim(BOB, 2), 0);
        vm.prank(SAFE);
        blitz.unpause();
        assertFalse(blitz.paused());
    }

    function test_BatchDeduplicatesAndRollsBackIfTheReceiverIsBlocked() public {
        _competing(0);
        vm.warp(GENESIS + 60);
        _competing(1);
        _settleAt(0, SIGNER_KEY);
        (,, uint64 close) = _time(1);
        vm.warp(close + 6 hours);
        uint256[] memory ids = new uint256[](4);
        ids[1] = 1;
        ids[2] = 1;
        ids[3] = 99;

        collateral.setBlacklisted(ALICE, true);
        vm.prank(ALICE);
        vm.expectRevert(abi.encodeWithSelector(MockCollateral.Blacklisted.selector, ALICE));
        blitz.claim(ids);
        assertFalse(blitz.roundInfo(0).claimStarted);
        assertEq(uint8(blitz.roundInfo(1).status), uint8(KismetBlitz.Status.Pending));
        assertEq(blitz.protocolFeesWithdrawable(), 0);

        collateral.setBlacklisted(ALICE, false);
        vm.prank(ALICE);
        assertEq(blitz.claim(ids), 39_520_000);
        vm.prank(ALICE);
        assertEq(blitz.claim(ids), 0);
        _assertSolvent();
    }

    function test_WithdrawFeesNeverConsumesPendingStakesAndSplits100To60() public {
        _competing(0);
        vm.warp(GENESIS + 60);
        _competing(1);
        _settleAt(0, SIGNER_KEY);
        blitz.withdrawFees();
        assertEq(collateral.balanceOf(TREASURY), 0);
        assertEq(blitz.feesAccrued(), 480_000);
        _openPayouts(0);
        assertEq(_claim(ALICE, 0), 29_520_000);
        blitz.withdrawFees();
        assertEq(collateral.balanceOf(TREASURY), 300_000);
        assertEq(collateral.balanceOf(INTEGRATOR), 180_000);
        assertEq(blitz.feesAccrued(), 0);
        assertEq(blitz.outstanding(), 30 * USDC);
        assertEq(blitz.unsettledDeposits(), 30 * USDC);
        assertEq(collateral.balanceOf(address(blitz)), 30 * USDC);
    }

    function test_FailedFeeTransferRollsBackAndAnotherWinnerCanClaim() public {
        _bet(ALICE, 0, 0, USDC);
        _bet(BOB, 0, 0, 2 * USDC);
        _bet(CAROL, 0, 1, 4 * USDC + 1);
        _settleAt(0, SIGNER_KEY);
        _openPayouts(0);
        assertGt(_claim(ALICE, 0), 0);
        collateral.setBlacklisted(INTEGRATOR, true);
        vm.expectRevert(abi.encodeWithSelector(MockCollateral.Blacklisted.selector, INTEGRATOR));
        blitz.withdrawFees();
        assertEq(collateral.balanceOf(TREASURY), 0);
        assertEq(blitz.feesAccrued(), 112_000);
        assertGt(_claim(BOB, 0), 0);
        assertEq(blitz.outstanding(), 0);
        assertEq(blitz.feesAccrued(), 112_001);
        collateral.setBlacklisted(INTEGRATOR, false);
        blitz.withdrawFees();
        assertEq(collateral.balanceOf(address(blitz)), 0);
    }
}
