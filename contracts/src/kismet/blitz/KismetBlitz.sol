// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {
    AccessControlDefaultAdminRules
} from "@openzeppelin/contracts/access/extensions/AccessControlDefaultAdminRules.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";

/// @notice 以 6 位 ERC-20 USDC 收付的三资产分钟彩池。
contract KismetBlitz is AccessControlDefaultAdminRules, EIP712, Pausable, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    uint256 public constant MAX_FEE_BPS = 500;
    uint128 public constant MIN_BET = 10_000;
    uint64 public constant MAX_CLAIM_DELAY = 1 days;
    uint256 private constant BPS = 10_000;

    bytes32 public constant GUARDIAN_ROLE = keccak256("GUARDIAN_ROLE");
    bytes32 public constant SNAPSHOT_TYPEHASH = keccak256("Snapshot(uint64 t,uint256[3] prices,bytes32 evidenceHash)");
    bytes32 public constant VOID_SNAPSHOT_TYPEHASH = keccak256("VoidSnapshot(uint64 t,bytes32 evidenceHash)");

    IERC20 public immutable USDC;
    uint64 public immutable GENESIS;
    uint64 public immutable PERIOD;
    uint64 public immutable BETTING_BUFFER;
    uint64 public immutable SETTLE_MIN_DELAY;
    uint64 public immutable CLAIM_DELAY;
    uint64 public immutable TIMEOUT;
    uint256 public immutable PRICE_PRECISION;
    uint256 public immutable PRICE_UPPER_BOUND;
    address public immutable PROTOCOL_TREASURY;
    address public immutable INTEGRATOR;
    address public immutable INITIAL_SIGNER;

    bytes32 private immutable _ASSET_0;
    bytes32 private immutable _ASSET_1;
    bytes32 private immutable _ASSET_2;

    enum Status {
        Empty,
        Pending,
        Settled,
        Refundable
    }

    enum VoidReason {
        NoCounterparty,
        Timeout,
        Guardian,
        SignedVoid,
        Equivocation,
        SignerQuarantined
    }

    struct DeploymentConfig {
        IERC20 usdc;
        uint64 genesis;
        uint64 period;
        uint64 bettingBuffer;
        uint64 settleMinDelay;
        uint64 claimDelay;
        uint64 timeout;
        bytes32[3] assets;
        uint256 pricePrecision;
        uint256 priceUpperBound;
        address initialSigner;
        address protocolTreasury;
        address integrator;
        address admin;
        address guardian;
    }

    struct Params {
        uint16 protocolBps;
        uint16 integratorBps;
        address signer;
        uint128 minBet;
        uint128 maxUserBet;
        uint128 maxRoundPool;
        uint128 maxOutcomePool;
    }

    struct Snapshot {
        uint64 t;
        uint256[3] prices;
        bytes32 evidenceHash;
    }

    struct VoidSnapshot {
        uint64 t;
        bytes32 evidenceHash;
    }

    struct Round {
        Status status;
        uint8 winnerMask;
        bool claimStarted;
        Params params;
        uint256[3] stakes;
        uint256 total;
        uint256 winningStake;
        uint256 fee;
        uint256 payoutPool;
        uint256 claimedWinningStake;
        uint256 paid;
    }

    struct Position {
        uint256[3] stakes;
        bool claimed;
    }

    mapping(uint256 roundId => Round) private _rounds;
    mapping(uint256 roundId => mapping(address user => Position)) private _positions;
    mapping(address signer => bool) public quarantinedSigners;
    mapping(address signer => mapping(bytes32 evidenceHash => bool)) private _provedEquivocations;

    Params private _previousParams;
    Params private _scheduledParams;
    uint256 private _effectiveRound;

    /// @notice 全部未付用户负债，含待结算押金和尚未释放的派彩余尘。
    uint256 public outstanding;
    uint256 public unsettledDeposits;
    /// @notice 全部计提费用，含尚可因作废而撤回的部分。
    uint256 public feesAccrued;
    uint256 public protocolFeesWithdrawable;
    uint256 public integratorFeesWithdrawable;

    error InvalidConfig();
    error InvalidRoundId();
    error WrongRound();
    error BettingClosed();
    error InvalidOutcome();
    error BelowMinimum();
    error UserLimitExceeded();
    error RoundLimitExceeded();
    error OutcomeLimitExceeded();
    error InvalidRoundState();
    error SettlementClosed();
    error RefundUnavailable();
    error InvalidSnapshotTime();
    error InvalidPrice();
    error InvalidSignature();
    error NoAffectedRound();
    error InvalidEquivocation();
    error SignerQuarantined();
    error IncorrectCollateralReceived();
    error InsufficientCollateral();

    event BetPlaced(uint256 indexed roundId, address indexed user, uint8 indexed outcome, uint256 amount);
    event RoundSettled(
        uint256 indexed roundId,
        uint256[3] startPrices,
        uint256[3] endPrices,
        uint8 winnerMask,
        uint256 total,
        uint256 fee,
        bytes32 evidenceHashStart,
        bytes32 evidenceHashEnd
    );
    event RoundVoided(uint256 indexed roundId, VoidReason indexed reason, bytes32 evidenceHash);
    event Claimed(uint256 indexed roundId, address indexed user, uint256 amount, bool isRefund);
    event SignerRotated(address indexed previousSigner, address indexed newSigner, uint256 indexed effectiveRound);
    event ParamsUpdated(
        uint256 indexed effectiveRound,
        uint16 protocolBps,
        uint16 integratorBps,
        uint128 minBet,
        uint128 maxUserBet,
        uint128 maxRoundPool,
        uint128 maxOutcomePool
    );
    event EquivocationProved(uint64 indexed t, address indexed signer, bytes32 digestA, bytes32 digestB);
    event SignerQuarantinedAt(address indexed signer, uint64 indexed t);
    event FeesReleased(uint256 indexed roundId, uint256 protocol, uint256 integrator, bool isDust);
    event FeesWithdrawn(uint256 protocolAmount, uint256 integratorAmount);

    constructor(DeploymentConfig memory config)
        AccessControlDefaultAdminRules(1 days, config.admin)
        EIP712("KismetBlitz", "1")
    {
        uint256 firstMinute = Math.ceilDiv(block.timestamp, 60) * 60;
        if (
            address(config.usdc) == address(0) || config.initialSigner == address(0)
                || config.protocolTreasury == address(0) || config.integrator == address(0)
                || config.guardian == address(0) || config.genesis % 60 != 0 || config.genesis > firstMinute
                || config.genesis > type(uint64).max - 120 || config.period != 60 || config.bettingBuffer != 2
                || uint256(config.genesis) + config.period <= block.timestamp || config.timeout != 6 hours
                || config.settleMinDelay < 10 || config.settleMinDelay >= config.timeout
                || config.claimDelay < config.settleMinDelay || config.claimDelay > MAX_CLAIM_DELAY
                || config.pricePrecision == 0 || config.priceUpperBound < config.pricePrecision
                || config.priceUpperBound > type(uint128).max
        ) revert InvalidConfig();

        bytes32[3] memory assets_ = config.assets;
        if (
            assets_[0] == bytes32(0) || assets_[1] == bytes32(0) || assets_[2] == bytes32(0) || assets_[0] == assets_[1]
                || assets_[0] == assets_[2] || assets_[1] == assets_[2]
        ) revert InvalidConfig();

        USDC = config.usdc;
        GENESIS = config.genesis;
        PERIOD = config.period;
        BETTING_BUFFER = config.bettingBuffer;
        SETTLE_MIN_DELAY = config.settleMinDelay;
        CLAIM_DELAY = config.claimDelay;
        TIMEOUT = config.timeout;
        PRICE_PRECISION = config.pricePrecision;
        PRICE_UPPER_BOUND = config.priceUpperBound;
        PROTOCOL_TREASURY = config.protocolTreasury;
        INTEGRATOR = config.integrator;
        INITIAL_SIGNER = config.initialSigner;
        _ASSET_0 = assets_[0];
        _ASSET_1 = assets_[1];
        _ASSET_2 = assets_[2];
        _scheduledParams = Params({
            protocolBps: 100,
            integratorBps: 60,
            signer: config.initialSigner,
            minBet: 1e6,
            maxUserBet: 50e6,
            maxRoundPool: 1000e6,
            maxOutcomePool: 500e6
        });
        _grantRole(GUARDIAN_ROLE, config.guardian);
        emit ParamsUpdated(0, 100, 60, 1e6, 50e6, 1000e6, 500e6);
        emit SignerRotated(address(0), config.initialSigner, 0);
    }

    function assets() external view returns (bytes32[3] memory) {
        return [_ASSET_0, _ASSET_1, _ASSET_2];
    }

    function currentRound() public view returns (uint256) {
        if (block.timestamp < GENESIS) revert BettingClosed();
        return (block.timestamp - GENESIS) / PERIOD;
    }

    function roundTimes(uint256 roundId) public view returns (uint64 open, uint64 lock, uint64 close) {
        if (roundId > (type(uint64).max - GENESIS - 2 * PERIOD) / PERIOD) revert InvalidRoundId();
        open = SafeCast.toUint64(GENESIS + roundId * PERIOD);
        lock = open + PERIOD;
        close = lock + PERIOD;
    }

    function roundInfo(uint256 roundId) external view returns (Round memory) {
        return _rounds[roundId];
    }

    function positionInfo(uint256 roundId, address user) external view returns (Position memory) {
        return _positions[roundId][user];
    }

    function currentParams() external view returns (Params memory) {
        uint256 roundId = block.timestamp < GENESIS ? 0 : currentRound();
        return _paramsFor(roundId);
    }

    function scheduledParams() external view returns (uint256 effectiveRound, Params memory params) {
        return (_effectiveRound, _scheduledParams);
    }

    function setParams(
        uint16 protocolBps,
        uint16 integratorBps,
        uint128 minBet,
        uint128 maxUserBet,
        uint128 maxRoundPool,
        uint128 maxOutcomePool
    ) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (
            uint256(protocolBps) + integratorBps > MAX_FEE_BPS || minBet < MIN_BET || minBet > maxUserBet
                || minBet > maxOutcomePool || maxUserBet > maxRoundPool || maxOutcomePool >= maxRoundPool
        ) revert InvalidConfig();
        Params memory params = Params({
            protocolBps: protocolBps,
            integratorBps: integratorBps,
            signer: _scheduledParams.signer,
            minBet: minBet,
            maxUserBet: maxUserBet,
            maxRoundPool: maxRoundPool,
            maxOutcomePool: maxOutcomePool
        });
        uint256 effective = _schedule(params);
        emit ParamsUpdated(effective, protocolBps, integratorBps, minBet, maxUserBet, maxRoundPool, maxOutcomePool);
    }

    function rotateSigner(address signer) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (signer == address(0)) revert InvalidConfig();
        if (quarantinedSigners[signer]) revert SignerQuarantined();
        Params memory params = _scheduledParams;
        address previousSigner = params.signer;
        params.signer = signer;
        emit SignerRotated(previousSigner, signer, _schedule(params));
    }

    function _schedule(Params memory params) private returns (uint256 effective) {
        if (block.timestamp >= GENESIS) {
            uint256 roundId = currentRound();
            _previousParams = _paramsFor(roundId);
            effective = roundId + 1;
        }
        _scheduledParams = params;
        _effectiveRound = effective;
    }

    function _paramsFor(uint256 roundId) private view returns (Params memory) {
        return roundId < _effectiveRound ? _previousParams : _scheduledParams;
    }

    function pause() external onlyRole(GUARDIAN_ROLE) {
        _pause();
    }

    function unpause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        _unpause();
    }

    /// @param outcome 资产索引，依次为 0、1、2。
    function bet(uint256 roundId, uint8 outcome, uint256 amount) external whenNotPaused nonReentrant {
        if (roundId != currentRound()) revert WrongRound();
        (, uint64 lock,) = roundTimes(roundId);
        if (block.timestamp >= lock - BETTING_BUFFER) revert BettingClosed();
        if (outcome >= 3) revert InvalidOutcome();

        Round storage round = _rounds[roundId];
        if (round.status == Status.Empty) {
            round.status = Status.Pending;
            round.params = _paramsFor(roundId);
        }
        if (round.status != Status.Pending) revert InvalidRoundState();
        Params storage params = round.params;
        if (quarantinedSigners[params.signer]) revert SignerQuarantined();
        if (amount < params.minBet) revert BelowMinimum();
        Position storage position = _positions[roundId][msg.sender];
        if (amount > params.maxUserBet - _stake(position.stakes, 7)) revert UserLimitExceeded();
        if (amount > params.maxRoundPool - round.total) revert RoundLimitExceeded();
        if (amount > params.maxOutcomePool - round.stakes[outcome]) revert OutcomeLimitExceeded();

        position.stakes[outcome] += amount;
        round.stakes[outcome] += amount;
        round.total += amount;
        unsettledDeposits += amount;
        outstanding += amount;

        uint256 balanceBefore = USDC.balanceOf(address(this));
        USDC.safeTransferFrom(msg.sender, address(this), amount);
        if (USDC.balanceOf(address(this)) != balanceBefore + amount) revert IncorrectCollateralReceived();
        emit BetPlaced(roundId, msg.sender, outcome, amount);
    }

    function snapshotDigest(Snapshot calldata snapshot) external view returns (bytes32) {
        return _snapshotDigest(snapshot);
    }

    function voidSnapshotDigest(VoidSnapshot calldata snapshot) public view returns (bytes32) {
        return _hashTypedDataV4(keccak256(abi.encode(VOID_SNAPSHOT_TYPEHASH, snapshot.t, snapshot.evidenceHash)));
    }

    function _snapshotDigest(Snapshot calldata snapshot) private view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(SNAPSHOT_TYPEHASH, snapshot.t, keccak256(abi.encode(snapshot.prices)), snapshot.evidenceHash)
            )
        );
    }

    function settle(
        uint256 roundId,
        Snapshot calldata start,
        Snapshot calldata end,
        bytes calldata sigStart,
        bytes calldata sigEnd
    ) external nonReentrant {
        _settle(roundId, start, end, sigStart, sigEnd);
    }

    function settleAndClaim(
        uint256 roundId,
        Snapshot calldata start,
        Snapshot calldata end,
        bytes calldata sigStart,
        bytes calldata sigEnd
    ) external nonReentrant returns (uint256 amount) {
        Round storage round = _rounds[roundId];
        if (round.status == Status.Pending && !_refundPending(roundId, round)) {
            _settle(roundId, start, end, sigStart, sigEnd);
        }
        amount = _claim(roundId, round, msg.sender);
        if (amount != 0) USDC.safeTransfer(msg.sender, amount);
    }

    function _settle(
        uint256 roundId,
        Snapshot calldata start,
        Snapshot calldata end,
        bytes calldata sigStart,
        bytes calldata sigEnd
    ) private whenNotPaused {
        Round storage round = _rounds[roundId];
        if (round.status != Status.Pending) revert InvalidRoundState();
        (, uint64 lock, uint64 close) = roundTimes(roundId);
        if (block.timestamp < uint256(close) + SETTLE_MIN_DELAY || block.timestamp >= uint256(close) + TIMEOUT) {
            revert SettlementClosed();
        }
        if (start.t != lock || end.t != close) revert InvalidSnapshotTime();
        _verifySnapshots(round.params.signer, start, end, sigStart, sigEnd);
        _finalizeSettlement(roundId, round, start, end);
    }

    function _verifySnapshots(
        address signer,
        Snapshot calldata start,
        Snapshot calldata end,
        bytes calldata sigStart,
        bytes calldata sigEnd
    ) private view {
        _validatePrices(start.prices);
        _validatePrices(end.prices);
        if (
            quarantinedSigners[signer] || _recover(_snapshotDigest(start), sigStart) != signer
                || _recover(_snapshotDigest(end), sigEnd) != signer
        ) revert InvalidSignature();
    }

    function _finalizeSettlement(uint256 roundId, Round storage round, Snapshot calldata start, Snapshot calldata end)
        private
    {
        uint8 mask = _winnerMask(start.prices, end.prices);
        round.winnerMask = mask;
        uint256 winningStake = _stake(round.stakes, mask);
        round.winningStake = winningStake;
        uint256 total = round.total;
        if (winningStake == 0 || winningStake == total) {
            _voidRound(roundId, round, VoidReason.NoCounterparty, bytes32(0));
            return;
        }
        uint256 fee = Math.mulDiv(total, _feeBps(round.params), BPS);
        round.status = Status.Settled;
        round.fee = fee;
        round.payoutPool = total - fee;
        unsettledDeposits -= total;
        outstanding -= fee;
        feesAccrued += fee;
        _emitSettled(roundId, round, start, end);
    }

    function _emitSettled(uint256 roundId, Round storage round, Snapshot calldata start, Snapshot calldata end)
        private
    {
        emit RoundSettled(
            roundId,
            start.prices,
            end.prices,
            round.winnerMask,
            round.total,
            round.fee,
            start.evidenceHash,
            end.evidenceHash
        );
    }

    function _validatePrices(uint256[3] calldata prices) private view {
        for (uint256 i; i < 3; ++i) {
            if (prices[i] == 0 || prices[i] > PRICE_UPPER_BOUND) revert InvalidPrice();
        }
    }

    function _winnerMask(uint256[3] calldata start, uint256[3] calldata end) private pure returns (uint8 mask) {
        uint256 best = 0;
        mask = 1;
        for (uint8 i = 1; i < 3; ++i) {
            uint256 candidate = end[i] * start[best];
            uint256 incumbent = end[best] * start[i];
            if (candidate > incumbent) {
                best = i;
                mask = uint8(1) << i;
            } else if (candidate == incumbent) {
                mask |= uint8(1) << i;
            }
        }
    }

    function _stake(uint256[3] storage stakes, uint8 mask) private view returns (uint256 total) {
        for (uint8 i; i < 3; ++i) {
            if ((mask & (uint8(1) << i)) != 0) total += stakes[i];
        }
    }

    function _recover(bytes32 digest, bytes calldata signature) private pure returns (address signer) {
        (signer,,) = ECDSA.tryRecoverCalldata(digest, signature);
        if (signer == address(0)) revert InvalidSignature();
    }

    function voidSnapshot(VoidSnapshot calldata snapshot, bytes calldata signature) external nonReentrant {
        address signer = _recover(voidSnapshotDigest(snapshot), signature);
        if (quarantinedSigners[signer]) revert SignerQuarantined();
        uint256 lockRound = _evidenceLockRound(snapshot.t);
        if (!_applyEvidence(lockRound, signer, VoidReason.SignedVoid, snapshot.evidenceHash)) revert NoAffectedRound();
    }

    function proveEquivocation(
        uint64 t,
        Snapshot calldata snapA,
        bytes calldata sigA,
        Snapshot calldata snapB,
        bytes calldata sigB
    ) external nonReentrant {
        if (snapA.t != t || snapB.t != t) revert InvalidSnapshotTime();
        _proveEquivocation(t, _snapshotDigest(snapA), sigA, _snapshotDigest(snapB), sigB);
    }

    function proveMixedEquivocation(
        uint64 t,
        Snapshot calldata snapshot,
        bytes calldata snapshotSignature,
        VoidSnapshot calldata invalid,
        bytes calldata voidSignature
    ) external nonReentrant {
        if (snapshot.t != t || invalid.t != t) revert InvalidSnapshotTime();
        _proveEquivocation(t, _snapshotDigest(snapshot), snapshotSignature, voidSnapshotDigest(invalid), voidSignature);
    }

    function _proveEquivocation(uint64 t, bytes32 digestA, bytes calldata sigA, bytes32 digestB, bytes calldata sigB)
        private
    {
        uint256 lockRound = _evidenceLockRound(t);
        address signer = _recover(digestA, sigA);
        if (digestA == digestB || _recover(digestB, sigB) != signer) revert InvalidEquivocation();

        if (digestA > digestB) (digestA, digestB) = (digestB, digestA);
        bytes32 evidenceHash = keccak256(abi.encode(digestA, digestB));
        // 不同签名者可以签同一组负载，证据去重需按签名者隔离。
        if (_provedEquivocations[signer][evidenceHash]) return;
        _provedEquivocations[signer][evidenceHash] = true;
        _applyEvidence(lockRound, signer, VoidReason.Equivocation, evidenceHash);
        emit EquivocationProved(t, signer, digestA, digestB);
        if (!quarantinedSigners[signer]) {
            quarantinedSigners[signer] = true;
            emit SignerQuarantinedAt(signer, t);
        }
    }

    function _evidenceLockRound(uint64 t) private view returns (uint256) {
        uint256 firstLock = uint256(GENESIS) + PERIOD;
        if (t < firstLock || (t - firstLock) % PERIOD != 0 || block.timestamp < uint256(t) + SETTLE_MIN_DELAY) {
            revert InvalidSnapshotTime();
        }
        return (t - firstLock) / PERIOD;
    }

    function _applyEvidence(uint256 lockRound, address signer, VoidReason reason, bytes32 evidenceHash)
        private
        returns (bool matched)
    {
        matched = _voidMatching(lockRound, signer, reason, evidenceHash);
        if (lockRound != 0 && _voidMatching(lockRound - 1, signer, reason, evidenceHash)) matched = true;
    }

    function _voidMatching(uint256 roundId, address signer, VoidReason reason, bytes32 evidenceHash)
        private
        returns (bool)
    {
        Round storage round = _rounds[roundId];
        if (round.params.signer != signer) return false;
        if (round.status == Status.Pending || (round.status == Status.Settled && !round.claimStarted)) {
            if (round.status == Status.Settled) {
                round.winnerMask = 0;
                round.winningStake = 0;
            }
            _voidRound(roundId, round, reason, evidenceHash);
        }
        return true;
    }

    function guardianVoid(uint256 roundId) external onlyRole(GUARDIAN_ROLE) nonReentrant {
        Round storage round = _rounds[roundId];
        if (round.status != Status.Pending) revert InvalidRoundState();
        _voidRound(roundId, round, VoidReason.Guardian, bytes32(0));
    }

    function markRefund(uint256 roundId) external nonReentrant {
        Round storage round = _rounds[roundId];
        if (round.status != Status.Pending || !_refundPending(roundId, round)) revert RefundUnavailable();
    }

    function _refundPending(uint256 roundId, Round storage round) private returns (bool) {
        if (quarantinedSigners[round.params.signer]) {
            _voidRound(roundId, round, VoidReason.SignerQuarantined, bytes32(0));
            return true;
        }
        (,, uint64 close) = roundTimes(roundId);
        if (block.timestamp < uint256(close) + TIMEOUT) return false;
        _voidRound(roundId, round, VoidReason.Timeout, bytes32(0));
        return true;
    }

    function _voidRound(uint256 roundId, Round storage round, VoidReason reason, bytes32 evidenceHash) private {
        if (round.status == Status.Pending) {
            unsettledDeposits -= round.total;
        } else {
            feesAccrued -= round.fee;
            outstanding += round.fee;
            round.fee = 0;
        }
        round.status = Status.Refundable;
        round.payoutPool = round.total;
        emit RoundVoided(roundId, reason, evidenceHash);
    }

    function claim(uint256[] calldata roundIds) external nonReentrant returns (uint256 amount) {
        for (uint256 i; i < roundIds.length; ++i) {
            uint256 roundId = roundIds[i];
            amount += _claim(roundId, _rounds[roundId], msg.sender);
        }
        if (amount != 0) USDC.safeTransfer(msg.sender, amount);
    }

    function _claim(uint256 roundId, Round storage round, address user) private returns (uint256 amount) {
        if (round.status == Status.Pending) _refundPending(roundId, round);
        bool isRefund = round.status == Status.Refundable;
        if (!isRefund) {
            if (round.status != Status.Settled) return 0;
            (,, uint64 close) = roundTimes(roundId);
            if (block.timestamp < uint256(close) + CLAIM_DELAY) return 0;
        }
        Position storage position = _positions[roundId][user];
        if (position.claimed) return 0;
        uint256 principal = _stake(position.stakes, isRefund ? 7 : round.winnerMask);
        if (principal == 0) return 0;

        position.claimed = true;
        if (isRefund) {
            amount = principal;
        } else {
            if (!round.claimStarted) _releaseFees(roundId, round.fee, round.params, false);
            amount = Math.mulDiv(round.payoutPool, principal, round.winningStake);
            round.claimedWinningStake += principal;
        }

        round.claimStarted = true;
        round.paid += amount;
        outstanding -= amount;
        if (!isRefund && round.claimedWinningStake == round.winningStake) {
            uint256 dust = round.payoutPool - round.paid;
            outstanding -= dust;
            feesAccrued += dust;
            _releaseFees(roundId, dust, round.params, true);
        }
        emit Claimed(roundId, user, amount, isRefund);
    }

    function _feeBps(Params storage params) private view returns (uint256) {
        return uint256(params.protocolBps) + params.integratorBps;
    }

    function _releaseFees(uint256 roundId, uint256 amount, Params storage params, bool isDust) private {
        if (amount == 0) return;
        uint256 feeBps = _feeBps(params);
        uint256 protocol = feeBps == 0 ? amount : Math.mulDiv(amount, params.protocolBps, feeBps);
        protocolFeesWithdrawable += protocol;
        uint256 integrator = amount - protocol;
        integratorFeesWithdrawable += integrator;
        emit FeesReleased(roundId, protocol, integrator, isDust);
    }

    /// @notice 任何人可触发提取，只向固定金库和集成方付款。
    function withdrawFees() external nonReentrant {
        uint256 protocol = protocolFeesWithdrawable;
        uint256 integrator = integratorFeesWithdrawable;
        uint256 amount = protocol + integrator;
        if (amount == 0) return;
        uint256 balance = USDC.balanceOf(address(this));
        // outstanding 已包含未结算押金，先保留全部用户负债及尚可撤销的费用。
        if (balance < outstanding || balance - outstanding < feesAccrued) revert InsufficientCollateral();
        protocolFeesWithdrawable = 0;
        integratorFeesWithdrawable = 0;
        feesAccrued -= amount;
        if (protocol != 0) USDC.safeTransfer(PROTOCOL_TREASURY, protocol);
        if (integrator != 0) USDC.safeTransfer(INTEGRATOR, integrator);
        emit FeesWithdrawn(protocol, integrator);
    }
}
