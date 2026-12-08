// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {KismetBlitz} from "../../src/kismet/blitz/KismetBlitz.sol";
import {MockCollateral} from "../utils/MockCollateral.sol";

abstract contract BlitzFixture is Test {
    uint64 internal constant GENESIS = 1200;
    uint256 internal constant SIGNER_KEY = 0xB1172;
    uint256 internal constant NEW_SIGNER_KEY = 0xB1173;
    uint128 internal constant USDC = 1e6;
    uint64 internal constant CLAIM_DELAY = 120;
    uint256 internal constant PRICE_LIMIT = 1e18;
    address internal constant ALICE = address(0xA11CE);
    address internal constant BOB = address(0xB0B);
    address internal constant CAROL = address(0xCA401);
    address internal constant SAFE = address(0x5AFE);
    address internal constant GUARDIAN = address(0x6A4D);
    address internal constant TREASURY = address(0x7EA5);
    address internal constant INTEGRATOR = address(0x187E);

    bytes32 private constant DOMAIN_TYPE =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant SNAPSHOT_TYPE = keccak256("Snapshot(uint64 t,uint256[3] prices,bytes32 evidenceHash)");
    bytes32 private constant VOID_TYPE = keccak256("VoidSnapshot(uint64 t,bytes32 evidenceHash)");

    KismetBlitz internal blitz;
    MockCollateral internal collateral;

    function setUp() public virtual {
        vm.warp(GENESIS);
        collateral = new MockCollateral("Test USDC", "USDC", 6);
        blitz = new KismetBlitz(_config(GENESIS));
        _fund(ALICE);
        _fund(BOB);
        _fund(CAROL);
    }

    function _config(uint64 start) internal view returns (KismetBlitz.DeploymentConfig memory) {
        bytes32[3] memory symbols;
        symbols[0] = "BTC";
        symbols[1] = "ETH";
        symbols[2] = "SOL";
        return KismetBlitz.DeploymentConfig({
            usdc: IERC20(address(collateral)),
            genesis: start,
            period: 60,
            bettingBuffer: 2,
            settleMinDelay: 10,
            claimDelay: CLAIM_DELAY,
            timeout: 6 hours,
            assets: symbols,
            pricePrecision: 1e8,
            priceUpperBound: PRICE_LIMIT,
            initialSigner: vm.addr(SIGNER_KEY),
            protocolTreasury: TREASURY,
            integrator: INTEGRATOR,
            admin: SAFE,
            guardian: GUARDIAN
        });
    }

    function _fund(address user) internal {
        collateral.mint(user, 10_000 * USDC);
        vm.prank(user);
        collateral.approve(address(blitz), type(uint256).max);
    }

    function _bet(address user, uint256 roundId, uint8 outcome, uint256 amount) internal {
        vm.prank(user);
        blitz.bet(roundId, outcome, amount);
    }

    function _competing(uint256 roundId) internal {
        _bet(ALICE, roundId, 0, 10 * USDC);
        _bet(BOB, roundId, 1, 20 * USDC);
    }

    function _time(uint256 roundId) internal pure returns (uint64 open, uint64 lock, uint64 close) {
        open = SafeCast.toUint64(GENESIS + roundId * 60);
        lock = open + 60;
        close = lock + 60;
    }

    function _snap(uint64 ts, uint256[3] memory prices) internal pure returns (KismetBlitz.Snapshot memory) {
        return KismetBlitz.Snapshot(ts, prices, keccak256(abi.encode(ts, prices)));
    }

    function _pair(uint256 roundId)
        internal
        pure
        returns (KismetBlitz.Snapshot memory start, KismetBlitz.Snapshot memory end)
    {
        (, uint64 lock, uint64 close) = _time(roundId);
        start = _snap(lock, [uint256(100), 100, 100]);
        end = _snap(close, [uint256(120), 100, 90]);
    }

    function _domain(address verifier, uint256 chainId) private pure returns (bytes32) {
        return keccak256(abi.encode(DOMAIN_TYPE, keccak256("KismetBlitz"), keccak256("1"), chainId, verifier));
    }

    function _digest(KismetBlitz.Snapshot memory snap, address verifier, uint256 chainId)
        internal
        pure
        returns (bytes32)
    {
        bytes32 payload =
            keccak256(abi.encode(SNAPSHOT_TYPE, snap.t, keccak256(abi.encode(snap.prices)), snap.evidenceHash));
        return keccak256(abi.encodePacked(hex"1901", _domain(verifier, chainId), payload));
    }

    function _sign(uint256 key, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    function _sig(KismetBlitz.Snapshot memory snap, uint256 key) internal view returns (bytes memory) {
        return _sign(key, _digest(snap, address(blitz), block.chainid));
    }

    function _voidSig(KismetBlitz.VoidSnapshot memory snap) internal view returns (bytes memory) {
        return _voidSig(snap, SIGNER_KEY);
    }

    function _voidSig(KismetBlitz.VoidSnapshot memory snap, uint256 key) internal view returns (bytes memory) {
        bytes32 payload = keccak256(abi.encode(VOID_TYPE, snap.t, snap.evidenceHash));
        return _sign(key, keccak256(abi.encodePacked(hex"1901", _domain(address(blitz), block.chainid), payload)));
    }

    function _settleAt(uint256 roundId, uint256 key) internal {
        (KismetBlitz.Snapshot memory start, KismetBlitz.Snapshot memory end) = _pair(roundId);
        vm.warp(end.t + 10);
        _settle(roundId, start, end, key);
    }

    function _settle(uint256 roundId, KismetBlitz.Snapshot memory start, KismetBlitz.Snapshot memory end, uint256 key)
        internal
    {
        blitz.settle(roundId, start, end, _sig(start, key), _sig(end, key));
    }

    function _claim(address user, uint256 roundId) internal returns (uint256) {
        uint256[] memory ids = new uint256[](1);
        ids[0] = roundId;
        vm.prank(user);
        return blitz.claim(ids);
    }

    function _openPayouts(uint256 roundId) internal {
        (,, uint64 close) = _time(roundId);
        if (block.timestamp < close + CLAIM_DELAY) vm.warp(close + CLAIM_DELAY);
    }

    function _assertSolvent() internal view {
        assertGe(collateral.balanceOf(address(blitz)), blitz.outstanding() + blitz.feesAccrued());
    }
}
