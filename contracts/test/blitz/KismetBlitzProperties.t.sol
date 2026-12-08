// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {BlitzFixture} from "./BlitzFixture.sol";
import {KismetBlitz} from "../../src/kismet/blitz/KismetBlitz.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";
import {Test} from "forge-std/Test.sol";

contract KismetBlitzFuzzTest is BlitzFixture {
    struct Expected {
        uint256 total;
        uint256 winning;
        uint256[3] stakes;
    }

    function testFuzz_ClaimOrderAndPayoutConservation(uint256 stakeSeed, uint256 orderSeed, uint8 outcomeSeed) public {
        uint8 mask = uint8(bound(outcomeSeed, 1, 6));
        address[3] memory users = [ALICE, BOB, CAROL];
        Expected memory expected = _fundRound(stakeSeed, mask, users);
        vm.assume(expected.winning != 0 && expected.winning < expected.total);

        _settleWithMask(mask);
        KismetBlitz.Round memory settled = blitz.roundInfo(0);
        assertEq(settled.winnerMask, mask);
        assertEq(settled.winningStake, expected.winning);
        uint256 fee = expected.total * 160 / 10_000;
        uint256 pool = expected.total - fee;
        assertEq(settled.fee, fee);
        assertEq(settled.payoutPool, pool);

        uint256 checkpoint = vm.snapshotState();
        uint256 first = orderSeed % 3;
        uint256 second = (first + 1 + (orderSeed / 3) % 2) % 3;
        uint256 third = 3 - first - second;
        uint256[3] memory paid;
        paid[first] = _claim(users[first], 0);
        paid[second] = _claim(users[second], 0);
        paid[third] = _claim(users[third], 0);
        uint256 totalPaid = _checkFinalAccounting(expected, paid, fee);
        uint256 protocolFees = blitz.protocolFeesWithdrawable();

        assertTrue(vm.revertToState(checkpoint));
        assertEq(_claim(users[third], 0), paid[third]);
        assertEq(_claim(users[second], 0), paid[second]);
        assertEq(_claim(users[first], 0), paid[first]);
        assertEq(_checkFinalAccounting(expected, paid, fee), totalPaid);
        assertEq(blitz.protocolFeesWithdrawable(), protocolFees);
    }

    function _fundRound(uint256 seed, uint8 mask, address[3] memory users) private returns (Expected memory result) {
        for (uint256 i; i < 3; ++i) {
            for (uint8 outcome; outcome < 3; ++outcome) {
                uint256 draw = uint256(keccak256(abi.encode(seed, i, outcome)));
                if (draw % 4 == 0) continue;
                uint256 amount = 1e6 + draw % 9e6;
                _bet(users[i], 0, outcome, amount);
                result.total += amount;
                if ((mask & (uint8(1) << outcome)) != 0) {
                    result.winning += amount;
                    result.stakes[i] += amount;
                }
            }
        }
    }

    function _settleWithMask(uint8 mask) private {
        (KismetBlitz.Snapshot memory start, KismetBlitz.Snapshot memory end) = _pair(0);
        for (uint8 i; i < 3; ++i) {
            end.prices[i] = (mask & (uint8(1) << i)) == 0 ? 89 : 90;
        }
        vm.warp(end.t + 10);
        _settle(0, start, end, SIGNER_KEY);
    }

    function _checkFinalAccounting(Expected memory expected, uint256[3] memory paid, uint256 fee)
        private
        view
        returns (uint256 totalPaid)
    {
        uint256 pool = expected.total - fee;
        for (uint256 i; i < 3; ++i) {
            assertEq(paid[i], pool * expected.stakes[i] / expected.winning);
            totalPaid += paid[i];
        }
        assertLe(totalPaid, pool);
        assertEq(blitz.roundInfo(0).paid, totalPaid);
        assertEq(blitz.outstanding(), 0);
        assertEq(blitz.feesAccrued(), fee + pool - totalPaid);
        _assertSolvent();
    }
}

contract BlitzHandler is BlitzFixture {
    function actBet(uint8 userSeed, uint8 outcome, uint128 amount) external {
        uint256 id = blitz.currentRound();
        (, uint64 lock,) = _time(id);
        if (block.timestamp >= lock - 2 || blitz.roundInfo(id).status == KismetBlitz.Status.Refundable) return;
        address user = _user(userSeed);
        KismetBlitz.Position memory position = blitz.positionInfo(id, user);
        uint256 remaining = 50e6 - position.stakes[0] - position.stakes[1] - position.stakes[2];
        if (remaining >= 1e6) _bet(user, id, outcome % 3, bound(amount, 1e6, remaining));
    }

    function actAdvance(uint8 steps) external {
        vm.warp(block.timestamp + 1 + uint256(steps) % 180);
    }

    function actSettle(uint8 seed) external {
        uint256 id = _recentRound(seed);
        if (blitz.roundInfo(id).status != KismetBlitz.Status.Pending) return;
        (KismetBlitz.Snapshot memory start, KismetBlitz.Snapshot memory end) = _pair(id);
        if (block.timestamp >= end.t + 6 hours) return;
        if (block.timestamp < end.t + 10) vm.warp(end.t + 10);
        _settle(id, start, end, SIGNER_KEY);
    }

    function actRefund(uint8 seed, bool urgent) external {
        uint256 id = _recentRound(seed);
        if (blitz.roundInfo(id).status != KismetBlitz.Status.Pending) return;
        if (urgent) {
            vm.prank(GUARDIAN);
            blitz.guardianVoid(id);
        } else {
            (,, uint64 close) = _time(id);
            if (block.timestamp < close + 6 hours) vm.warp(close + 6 hours);
            blitz.markRefund(id);
        }
    }

    function actSignedVoid(uint8 seed) external {
        uint256 id = _recentRound(seed);
        KismetBlitz.Round memory round = blitz.roundInfo(id);
        if (
            round.status != KismetBlitz.Status.Pending
                && (round.status != KismetBlitz.Status.Settled || round.claimStarted)
        ) return;
        (, uint64 lock,) = _time(id);
        if (block.timestamp < lock + 10) vm.warp(lock + 10);
        KismetBlitz.VoidSnapshot memory invalid = KismetBlitz.VoidSnapshot(lock, keccak256("unavailable"));
        blitz.voidSnapshot(invalid, _voidSig(invalid));
    }

    function actClaim(uint8 seed, uint8 userSeed) external {
        _claim(_user(userSeed), _recentRound(seed));
    }

    function actWithdraw() external {
        blitz.withdrawFees();
    }

    function assertAccounting() external view {
        _assertSolvent();
        assertEq(collateral.balanceOf(address(blitz)), blitz.outstanding() + blitz.feesAccrued());
        assertLe(blitz.unsettledDeposits(), blitz.outstanding());
        assertLe(blitz.protocolFeesWithdrawable() + blitz.integratorFeesWithdrawable(), blitz.feesAccrued());
    }

    function _recentRound(uint8 seed) private view returns (uint256) {
        uint256 current = blitz.currentRound();
        return current - uint256(seed) % (current < 6 ? current + 1 : 7);
    }

    function _user(uint8 seed) private pure returns (address) {
        return [ALICE, BOB, CAROL][seed % 3];
    }
}

contract KismetBlitzInvariantTest is StdInvariant, Test {
    BlitzHandler private handler;

    function setUp() public {
        handler = new BlitzHandler();
        handler.setUp();
        bytes4[] memory selectors = new bytes4[](7);
        selectors[0] = handler.actBet.selector;
        selectors[1] = handler.actAdvance.selector;
        selectors[2] = handler.actSettle.selector;
        selectors[3] = handler.actRefund.selector;
        selectors[4] = handler.actClaim.selector;
        selectors[5] = handler.actWithdraw.selector;
        selectors[6] = handler.actSignedVoid.selector;
        targetContract(address(handler));
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
    }

    function invariant_BalanceCoversAllObligationsAndRemovableFees() public view {
        handler.assertAccounting();
    }
}
