// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {BlitzFixture} from "./BlitzFixture.sol";
import {KismetBlitz} from "../../src/kismet/blitz/KismetBlitz.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";
import {Test} from "forge-std/Test.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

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
        _openPayouts(0);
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
    uint256 private _nextKey = 0xC0FFEE;
    mapping(address => uint256) private _keys;
    uint256[] private _fundedRounds;
    mapping(uint256 => mapping(address => uint256)) private _received;

    function setUp() public override {
        super.setUp();
        _keys[vm.addr(SIGNER_KEY)] = SIGNER_KEY;
    }

    function actBet(uint8 userSeed, uint8 outcomeSeed, uint128 amount) external {
        uint256 id = blitz.currentRound();
        (, uint64 lock,) = _time(id);
        if (block.timestamp >= lock - 2 || blitz.paused()) return;
        KismetBlitz.Round memory round = blitz.roundInfo(id);
        bool empty = round.status == KismetBlitz.Status.Empty;
        if (!empty && round.status != KismetBlitz.Status.Pending) return;
        KismetBlitz.Params memory params = empty ? blitz.currentParams() : round.params;
        if (blitz.quarantinedSigners(params.signer)) return;

        address user = _user(userSeed);
        uint8 outcome = outcomeSeed % 3;
        KismetBlitz.Position memory position = blitz.positionInfo(id, user);
        uint256 remaining = params.maxUserBet - position.stakes[0] - position.stakes[1] - position.stakes[2];
        remaining = Math.min(remaining, params.maxRoundPool - round.total);
        remaining = Math.min(remaining, params.maxOutcomePool - round.stakes[outcome]);
        if (remaining < params.minBet) return;
        _bet(user, id, outcome, bound(amount, params.minBet, remaining));
        if (empty) _fundedRounds.push(id);
    }

    function actAdvance(uint8 steps) external {
        vm.warp(block.timestamp + 1 + uint256(steps) % 180);
    }

    function actSettle(uint8 seed, uint256 priceSeed) external {
        uint256 id = _selectedRound(seed);
        KismetBlitz.Round memory round = blitz.roundInfo(id);
        if (round.status != KismetBlitz.Status.Pending || blitz.paused()) return;
        if (blitz.quarantinedSigners(round.params.signer)) return;

        (KismetBlitz.Snapshot memory start, KismetBlitz.Snapshot memory end) = _pair(id);
        if (block.timestamp >= end.t + 6 hours) return;
        if (block.timestamp < end.t + 10) vm.warp(end.t + 10);
        for (uint256 i; i < 3; ++i) {
            end.prices[i] = 95 + uint256(keccak256(abi.encode(priceSeed, i))) % 10;
        }
        _settle(id, start, end, _keys[round.params.signer]);
    }

    function actRefund(uint8 seed, bool urgent) external {
        uint256 id = _selectedRound(seed);
        KismetBlitz.Round memory round = blitz.roundInfo(id);
        if (round.status != KismetBlitz.Status.Pending) return;
        if (urgent) {
            vm.prank(GUARDIAN);
            blitz.guardianVoid(id);
        } else {
            (,, uint64 close) = _time(id);
            if (!blitz.quarantinedSigners(round.params.signer) && block.timestamp < close + 6 hours) {
                vm.warp(close + 6 hours);
            }
            blitz.markRefund(id);
        }
    }

    function actSignedVoid(uint8 seed) external {
        uint256 id = _selectedRound(seed);
        KismetBlitz.Round memory round = blitz.roundInfo(id);
        if (
            round.status != KismetBlitz.Status.Pending
                && (round.status != KismetBlitz.Status.Settled || round.claimStarted)
        ) return;
        if (blitz.quarantinedSigners(round.params.signer)) return;
        (, uint64 lock,) = _time(id);
        if (block.timestamp < lock + 10) vm.warp(lock + 10);
        KismetBlitz.VoidSnapshot memory invalid = KismetBlitz.VoidSnapshot(lock, keccak256("unavailable"));
        blitz.voidSnapshot(invalid, _voidSig(invalid, _keys[round.params.signer]));
    }

    function actEquivocateAndRotate(uint8 seed, bool mixed) external {
        uint256 id = _selectedRound(seed);
        KismetBlitz.Round memory round = blitz.roundInfo(id);
        if (round.status == KismetBlitz.Status.Empty) return;
        (, uint64 lock,) = _time(id);
        if (block.timestamp < lock + 10) vm.warp(lock + 10);
        uint256 key = _keys[round.params.signer];
        KismetBlitz.Snapshot memory a = _snap(lock, [uint256(100), 100, 100]);
        if (mixed) {
            KismetBlitz.VoidSnapshot memory invalid = KismetBlitz.VoidSnapshot(lock, a.evidenceHash);
            blitz.proveMixedEquivocation(lock, a, _sig(a, key), invalid, _voidSig(invalid, key));
        } else {
            KismetBlitz.Snapshot memory b = _snap(lock, [uint256(110), 100, 100]);
            blitz.proveEquivocation(lock, a, _sig(a, key), b, _sig(b, key));
        }
        (, KismetBlitz.Params memory scheduled) = blitz.scheduledParams();
        if (blitz.quarantinedSigners(scheduled.signer)) {
            uint256 nextKey = _nextKey++;
            address nextSigner = vm.addr(nextKey);
            _keys[nextSigner] = nextKey;
            vm.prank(SAFE);
            blitz.rotateSigner(nextSigner);
        }
    }

    function actParams(uint16 protocolSeed, uint16 integratorSeed, uint8 limitSeed) external {
        uint16 protocol = uint16(bound(protocolSeed, 0, 500));
        uint16 integrator = uint16(bound(integratorSeed, 0, 500 - protocol));
        uint128 minimum = USDC * (1 + uint128(limitSeed) % 3);
        vm.prank(SAFE);
        blitz.setParams(protocol, integrator, minimum, minimum * 10, minimum * 40, minimum * 20);
    }

    function actPause(bool paused) external {
        if (paused && !blitz.paused()) {
            vm.prank(GUARDIAN);
            blitz.pause();
        } else if (!paused && blitz.paused()) {
            vm.prank(SAFE);
            blitz.unpause();
        }
    }

    function actClaim(uint8 seed, uint8 userSeed) external {
        uint256 id = _selectedRound(seed);
        address user = _user(userSeed);
        uint256 before = collateral.balanceOf(user);
        uint256 claimed = _claim(user, id);
        uint256 received = collateral.balanceOf(user) - before;
        assertEq(received, claimed);
        _received[id][user] += received;
    }

    function actWithdraw() external {
        blitz.withdrawFees();
    }

    function assertAccounting() external view {
        assertEq(collateral.balanceOf(address(blitz)), blitz.outstanding() + blitz.feesAccrued());
        assertLe(blitz.unsettledDeposits(), blitz.outstanding());
        assertLe(blitz.protocolFeesWithdrawable() + blitz.integratorFeesWithdrawable(), blitz.feesAccrued());
        for (uint256 i; i < _fundedRounds.length; ++i) {
            uint256 id = _fundedRounds[i];
            KismetBlitz.Round memory round = blitz.roundInfo(id);
            assertLe(round.paid, round.payoutPool);
            assertLe(round.payoutPool + round.fee, round.total);
            assertEq(_received[id][ALICE] + _received[id][BOB] + _received[id][CAROL], round.paid);
        }
    }

    function _selectedRound(uint8 seed) private view returns (uint256) {
        if (_fundedRounds.length == 0) return 0;
        return _fundedRounds[uint256(seed) % _fundedRounds.length];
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
        bytes4[] memory selectors = new bytes4[](10);
        selectors[0] = handler.actBet.selector;
        selectors[1] = handler.actAdvance.selector;
        selectors[2] = handler.actSettle.selector;
        selectors[3] = handler.actRefund.selector;
        selectors[4] = handler.actClaim.selector;
        selectors[5] = handler.actWithdraw.selector;
        selectors[6] = handler.actSignedVoid.selector;
        selectors[7] = handler.actEquivocateAndRotate.selector;
        selectors[8] = handler.actParams.selector;
        selectors[9] = handler.actPause.selector;
        targetContract(address(handler));
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
    }

    function invariant_BalanceCoversAllObligationsAndRemovableFees() public view {
        handler.assertAccounting();
    }
}
