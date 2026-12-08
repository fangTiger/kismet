// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {DeployBlitz} from "../../script/DeployBlitz.s.sol";
import {KismetBlitz} from "../../src/kismet/blitz/KismetBlitz.sol";
import {MockCollateral} from "../utils/MockCollateral.sol";

contract BlitzSafeProxyFixture {
    address private _singleton;

    constructor(address singleton) {
        _singleton = singleton;
    }

    function masterCopy() external view returns (address) {
        return _singleton;
    }

    fallback() external {
        address singleton = _singleton;
        assembly ("memory-safe") {
            let scratch := mload(0x40)
            calldatacopy(scratch, 0, calldatasize())
            let success := delegatecall(gas(), singleton, scratch, calldatasize(), 0, 0)
            returndatacopy(scratch, 0, returndatasize())
            if iszero(success) { revert(scratch, returndatasize()) }
            return(scratch, returndatasize())
        }
    }
}

contract BlitzSafeFactoryFixture {
    function proxyCreationCode() external pure returns (bytes memory) {
        return type(BlitzSafeProxyFixture).creationCode;
    }
}

contract BlitzSafeSingletonFixture {
    address private _singleton;
    uint256 private _threshold;
    address[] private _owners;

    function setSafe(uint256 threshold, address[] calldata owners) external {
        _threshold = threshold;
        _owners = owners;
    }

    function VERSION() external pure returns (string memory) {
        return "1.4.1";
    }

    function getThreshold() external view returns (uint256) {
        return _threshold;
    }

    function getOwners() external view returns (address[] memory) {
        return _owners;
    }
}

contract DeployBlitzHarness is DeployBlitz {
    bytes32 internal constant BLOCK_HASH = keccak256("Blitz creation block");
    string private _source;
    string private _txn;
    string private _receipt;
    bytes32 private _constructorTx;

    function setSource(string memory source) external {
        _source = source;
    }

    function setRpc(string memory txn, string memory receipt, bytes32 constructorTx) external {
        _txn = txn;
        _receipt = receipt;
        _constructorTx = constructorTx;
    }

    function _deploymentRecord() internal view override returns (string memory) {
        return _source;
    }

    function _rpc(string memory method, string memory) internal view override returns (string memory) {
        if (keccak256(bytes(method)) == keccak256("eth_getTransactionByHash")) return _txn;
        return _receipt;
    }

    function _creationLogs(uint256 startBlock, address deployed, bytes32[] memory topics)
        internal
        view
        override
        returns (Vm.EthGetLogs[] memory logs)
    {
        logs = new Vm.EthGetLogs[](1);
        logs[0].blockNumber = SafeCast.toUint64(startBlock);
        logs[0].blockHash = BLOCK_HASH;
        logs[0].emitter = deployed;
        logs[0].topics = topics;
        logs[0].transactionHash = _constructorTx;
    }

    function manifest(string memory receipts, address signer, address guardian) external returns (string memory) {
        return _manifest(receipts, signer, guardian);
    }
}

contract DeployBlitzTest is Test {
    address private constant SIGNER = address(0xB1172);
    address private constant GUARDIAN = address(0x6A4D);
    address private constant DEPLOYER = address(0xDE01);
    address private constant HOT_WALLET = address(0xDE02);
    address private constant BADGE_SIGNER = address(0xDE03);
    address private constant TREASURY = address(0xDE04);
    address private constant INTEGRATOR = address(0xDE05);
    address private constant ARC_USDC = 0x3600000000000000000000000000000000000000;
    address private constant SAFE_SINGLETON = 0x41675C099F32341bf84BFc5382aF534df5C7461a;
    address private constant SAFE_FACTORY = 0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67;
    bytes32 private constant BLOCK_HASH = keccak256("Blitz creation block");
    bytes32 private constant TX_HASH = keccak256("Blitz creation transaction");
    uint64 private constant DEPLOYMENT_NONCE = 1;

    DeployBlitzHarness private script;
    address private safe;
    address[] private owners;

    function setUp() public {
        vm.chainId(5042002);
        vm.warp(1201);
        vm.roll(100);
        vm.setNonce(DEPLOYER, DEPLOYMENT_NONCE);
        vm.etch(SAFE_SINGLETON, address(new BlitzSafeSingletonFixture()).code);
        vm.etch(SAFE_FACTORY, address(new BlitzSafeFactoryFixture()).code);
        safe = address(new BlitzSafeProxyFixture(SAFE_SINGLETON));
        owners.push(address(0x01A));
        owners.push(address(0x01B));
        owners.push(address(0x01C));
        BlitzSafeSingletonFixture(safe).setSafe(2, owners);
        script = new DeployBlitzHarness();
        _setRecord(GUARDIAN, true);
    }

    function test_LocalDeployUsesMockAndMinuteAlignedGenesis() public {
        vm.chainId(31337);
        KismetBlitz blitz = script.run(SIGNER, GUARDIAN);
        MockCollateral mock = MockCollateral(address(blitz.USDC()));
        assertEq(mock.decimals(), 6);
        assertEq(blitz.INITIAL_SIGNER(), SIGNER);
        assertEq(blitz.GENESIS(), 1260);
        assertEq(blitz.PRICE_PRECISION(), 1e8);
        assertEq(blitz.CLAIM_DELAY(), 120);
        assertTrue(blitz.hasRole(blitz.GUARDIAN_ROLE(), GUARDIAN));
    }

    function test_ArcDeployVerifiesSafeOwnerSetAndUsesDedicatedGuardian() public {
        assertEq(ARC_USDC.code.length, 0);
        KismetBlitz blitz = script.run(SIGNER, GUARDIAN);
        assertEq(address(blitz.USDC()), ARC_USDC);
        assertEq(blitz.defaultAdmin(), safe);
        assertTrue(blitz.hasRole(blitz.GUARDIAN_ROLE(), GUARDIAN));
        assertFalse(blitz.hasRole(blitz.GUARDIAN_ROLE(), safe));
        assertEq(blitz.PROTOCOL_TREASURY(), TREASURY);
        assertEq(blitz.INTEGRATOR(), INTEGRATOR);
        assertEq(blitz.INITIAL_SIGNER(), SIGNER);
    }

    function test_ArcRejectsMissingGuardianEvenWhenSuppliedAsArgument() public {
        _setRecord(GUARDIAN, false);
        vm.expectRevert(DeployBlitz.InvalidExistingDeployment.selector);
        script.run(SIGNER, GUARDIAN);
    }

    function test_ArcRejectsAmbiguousGuardianRolesAndContractGuardian() public {
        address[5] memory forbidden = [safe, DEPLOYER, HOT_WALLET, address(script), address(0)];
        for (uint256 i; i < forbidden.length; ++i) {
            _setRecord(forbidden[i], true);
            vm.expectRevert(DeployBlitz.InvalidGuardian.selector);
            script.run(SIGNER, forbidden[i]);
        }
        _setRecord(GUARDIAN, true);
        vm.expectRevert(DeployBlitz.InvalidGuardian.selector);
        script.run(SIGNER, address(0xB1173));
    }

    function test_ArcRejectsSignerReuseAcrossAllRolesAndCaller() public {
        address[8] memory forbidden =
            [DEPLOYER, HOT_WALLET, BADGE_SIGNER, safe, TREASURY, INTEGRATOR, GUARDIAN, address(this)];
        for (uint256 i; i < forbidden.length; ++i) {
            vm.expectRevert(DeployBlitz.InvalidSigner.selector);
            script.run(forbidden[i], GUARDIAN);
        }
    }

    function test_ArcRejectsInvalidSafeImplementationThresholdAndOwnerSet() public {
        vm.store(safe, bytes32(0), bytes32(uint256(uint160(address(0xDEAD)))));
        vm.expectRevert(DeployBlitz.InvalidSafe.selector);
        script.run(SIGNER, GUARDIAN);
        vm.store(safe, bytes32(0), bytes32(uint256(uint160(SAFE_SINGLETON))));

        BlitzSafeSingletonFixture(safe).setSafe(1, owners);
        vm.expectRevert(DeployBlitz.InvalidSafe.selector);
        script.run(SIGNER, GUARDIAN);

        address[] memory differentOwners = owners;
        differentOwners[2] = address(0xDEAD);
        BlitzSafeSingletonFixture(safe).setSafe(2, differentOwners);
        vm.expectRevert(DeployBlitz.InvalidSafe.selector);
        script.run(SIGNER, GUARDIAN);

        vm.etch(safe, address(new BlitzSafeSingletonFixture()).code);
        vm.expectRevert(DeployBlitz.InvalidSafe.selector);
        script.run(SIGNER, GUARDIAN);
    }

    function test_ArcManifestVerifiesRpcAndWritesNestedConfig() public {
        KismetBlitz blitz = script.run(SIGNER, GUARDIAN);
        _setRpc(blitz, DEPLOYER, _input(blitz), "0x1", TX_HASH);
        vm.warp(1800);
        string memory manifest = script.manifest(_localReceipt(blitz, "0x1"), SIGNER, GUARDIAN);
        assertEq(vm.getBlockTimestamp(), 1800);
        assertEq(vm.parseJsonUint(manifest, ".chainId"), 5042002);
        assertEq(vm.parseJsonUint(manifest, ".startBlock"), 99);
        assertEq(vm.parseJsonAddress(manifest, ".addresses.blitz"), address(blitz));
        assertEq(vm.parseJsonAddress(manifest, ".config.usdc"), ARC_USDC);
        assertEq(vm.parseJsonUint(manifest, ".config.genesis"), blitz.GENESIS());
        assertEq(vm.parseJsonUint(manifest, ".config.claimDelay"), 120);
        assertEq(vm.parseJsonAddress(manifest, ".config.initialSigner"), SIGNER);
        assertEq(vm.parseJsonAddress(manifest, ".config.guardian"), GUARDIAN);
        assertEq(vm.parseJsonBytes32(manifest, ".deploymentTx"), TX_HASH);
    }

    function test_ArcManifestRejectsBadLocalReceiptRpcSenderInputReceiptAndLog() public {
        KismetBlitz blitz = script.run(SIGNER, GUARDIAN);
        string memory valid = _localReceipt(blitz, "0x1");
        bytes memory input = _input(blitz);
        vm.expectRevert(DeployBlitz.InvalidReceipt.selector);
        script.manifest(_localReceipt(blitz, "0x0"), SIGNER, GUARDIAN);

        _setRpc(blitz, HOT_WALLET, input, "0x1", TX_HASH);
        vm.expectRevert(DeployBlitz.InvalidReceipt.selector);
        script.manifest(valid, SIGNER, GUARDIAN);

        _setRpc(blitz, DEPLOYER, hex"6000", "0x1", TX_HASH);
        vm.expectRevert(DeployBlitz.DeploymentMismatch.selector);
        script.manifest(valid, SIGNER, GUARDIAN);

        _setRpc(blitz, DEPLOYER, input, "0x0", TX_HASH);
        vm.expectRevert(DeployBlitz.InvalidReceipt.selector);
        script.manifest(valid, SIGNER, GUARDIAN);

        _setRpc(blitz, DEPLOYER, input, "0x1", keccak256("Other transaction"));
        vm.expectRevert(DeployBlitz.InvalidReceipt.selector);
        script.manifest(valid, SIGNER, GUARDIAN);
    }

    function test_ArcManifestRejectsAlteredRuntimeAndNondefaultCurrentParams() public {
        KismetBlitz blitz = script.run(SIGNER, GUARDIAN);
        _setRpc(blitz, DEPLOYER, _input(blitz), "0x1", TX_HASH);
        string memory valid = _localReceipt(blitz, "0x1");
        bytes memory runtime = address(blitz).code;
        bytes memory changed = address(blitz).code;
        changed[changed.length - 1] ^= bytes1(uint8(1));
        vm.etch(address(blitz), changed);
        vm.expectRevert(DeployBlitz.DeploymentMismatch.selector);
        script.manifest(valid, SIGNER, GUARDIAN);

        vm.etch(address(blitz), runtime);
        vm.prank(safe);
        blitz.setParams(100, 60, 1e6, 50e6, 1000e6, 501e6);
        vm.expectRevert(DeployBlitz.DeploymentMismatch.selector);
        script.manifest(valid, SIGNER, GUARDIAN);
    }

    function test_UnknownDeploymentChainAndZeroSignerRevert() public {
        vm.chainId(1);
        vm.expectRevert(DeployBlitz.UnsupportedChain.selector);
        script.run(SIGNER, GUARDIAN);
        vm.chainId(31337);
        vm.expectRevert(DeployBlitz.InvalidSigner.selector);
        script.run(address(0), GUARDIAN);
    }

    function _setRecord(address guardian, bool includeGuardian) private {
        string memory key = includeGuardian ? "arcRoles" : "arcRolesWithoutGuardian";
        vm.serializeAddress(key, "collateral", ARC_USDC);
        vm.serializeAddress(key, "deployer", DEPLOYER);
        vm.serializeAddress(key, "highPriv", safe);
        vm.serializeAddress(key, "hotWallet", HOT_WALLET);
        vm.serializeAddress(key, "badgeSigner", BADGE_SIGNER);
        vm.serializeAddress(key, "treasury", TREASURY);
        vm.serializeAddress(key, "integrator", INTEGRATOR);
        address[] memory expected = new address[](3);
        for (uint256 i; i < 3; ++i) {
            expected[i] = owners[2 - i];
        }
        string memory roles = vm.serializeAddress(key, "safeOwners", expected);
        if (includeGuardian) roles = vm.serializeAddress(key, "guardian", guardian);
        vm.serializeUint("arcSource", "chainId", 5042002);
        script.setSource(vm.serializeString("arcSource", "config", roles));
    }

    function _input(KismetBlitz blitz) private view returns (bytes memory) {
        return abi.encodePacked(
            type(KismetBlitz).creationCode,
            abi.encode(
                KismetBlitz.DeploymentConfig({
                    usdc: IERC20(ARC_USDC),
                    genesis: blitz.GENESIS(),
                    period: 60,
                    bettingBuffer: 2,
                    settleMinDelay: 10,
                    claimDelay: 120,
                    timeout: 6 hours,
                    assets: [bytes32("BTC"), bytes32("ETH"), bytes32("SOL")],
                    pricePrecision: 1e8,
                    priceUpperBound: 1e18,
                    initialSigner: SIGNER,
                    protocolTreasury: TREASURY,
                    integrator: INTEGRATOR,
                    admin: safe,
                    guardian: GUARDIAN
                })
            )
        );
    }

    function _setRpc(KismetBlitz blitz, address sender, bytes memory input, string memory status, bytes32 logTx)
        private
    {
        string memory txn = string.concat(
            '{"hash":"',
            vm.toString(TX_HASH),
            '","blockHash":"',
            vm.toString(BLOCK_HASH),
            '","from":"',
            vm.toString(sender),
            '","to":null,"blockNumber":"0x63","nonce":"0x01","value":"0x0","input":"',
            vm.toString(input),
            '"}'
        );
        string memory receipt = string.concat(
            '{"transactionHash":"',
            vm.toString(TX_HASH),
            '","blockHash":"',
            vm.toString(BLOCK_HASH),
            '","from":"',
            vm.toString(DEPLOYER),
            '","blockNumber":"0x63","status":"',
            status,
            '","contractAddress":"',
            vm.toString(address(blitz)),
            '"}'
        );
        script.setRpc(txn, receipt, logTx);
    }

    function _localReceipt(KismetBlitz blitz, string memory status) private pure returns (string memory) {
        string memory deployed = vm.toString(address(blitz));
        string memory hash = vm.toString(TX_HASH);
        return string.concat(
            '{"chain":5042002,"pending":[],"transactions":[{"transactionType":"CREATE","contractName":"KismetBlitz","contractAddress":"',
            deployed,
            '","hash":"',
            hash,
            '"}],"receipts":[{"status":"',
            status,
            '","blockNumber":"0x63","blockHash":"',
            vm.toString(BLOCK_HASH),
            '","transactionHash":"',
            hash,
            '","contractAddress":"',
            deployed,
            '"}]}'
        );
    }
}
