// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {DeployBlitz} from "../../script/DeployBlitz.s.sol";
import {KismetBlitz} from "../../src/kismet/blitz/KismetBlitz.sol";
import {MockCollateral} from "../utils/MockCollateral.sol";

contract DeployBlitzHarness is DeployBlitz {
    bytes32 private _constructorTx;

    function setConstructorTx(bytes32 txHash) external {
        _constructorTx = txHash;
    }

    function _creationLogs(uint256 startBlock, address deployed, bytes32[] memory topics)
        internal
        view
        override
        returns (Vm.EthGetLogs[] memory logs)
    {
        logs = new Vm.EthGetLogs[](1);
        logs[0].blockNumber = SafeCast.toUint64(startBlock);
        logs[0].emitter = deployed;
        logs[0].topics = topics;
        logs[0].transactionHash = _constructorTx;
    }

    function manifest(string memory receipts, address signer) external returns (string memory) {
        return _manifest(receipts, signer);
    }
}

contract DeployBlitzTest is Test {
    address private constant SIGNER = address(0xB1172);
    address private constant ARC_USDC = 0x3600000000000000000000000000000000000000;

    function test_LocalDeployUsesMockAndMinuteAlignedGenesis() public {
        vm.chainId(31337);
        vm.warp(1201);
        DeployBlitz script = new DeployBlitz();
        KismetBlitz blitz = script.run(SIGNER);
        MockCollateral mock = MockCollateral(address(blitz.USDC()));
        assertEq(mock.decimals(), 6);
        assertEq(blitz.INITIAL_SIGNER(), SIGNER);
        assertEq(blitz.GENESIS(), 1260);
        assertEq(blitz.PRICE_PRECISION(), 1e8);
        assertTrue(blitz.hasRole(blitz.GUARDIAN_ROLE(), blitz.defaultAdmin()));
    }

    function test_ArcDeployUsesExistingRolesWithoutTokenCodeOrCalls() public {
        vm.chainId(5042002);
        vm.warp(1201);
        string memory existing = vm.readFile("deployments/5042002.json");
        DeployBlitz script = new DeployBlitz();
        assertEq(ARC_USDC.code.length, 0);
        KismetBlitz blitz = script.run(SIGNER);
        assertEq(address(blitz.USDC()), ARC_USDC);
        address safe = vm.parseJsonAddress(existing, ".config.highPriv");
        assertEq(blitz.defaultAdmin(), safe);
        assertTrue(blitz.hasRole(blitz.GUARDIAN_ROLE(), safe));
        assertEq(blitz.PROTOCOL_TREASURY(), vm.parseJsonAddress(existing, ".config.treasury"));
        assertEq(blitz.INTEGRATOR(), vm.parseJsonAddress(existing, ".config.integrator"));
        assertEq(blitz.INITIAL_SIGNER(), SIGNER);
    }

    function test_ArcManifestUsesSuccessfulCreateReceiptAndNestedConfig() public {
        vm.chainId(5042002);
        vm.warp(1201);
        vm.roll(100);
        DeployBlitzHarness script = new DeployBlitzHarness();
        KismetBlitz blitz = script.run(SIGNER);
        bytes32 txHash = keccak256("Blitz deployment");
        string memory valid = _receipt(blitz, txHash, "0x1");
        script.setConstructorTx(keccak256("unrelated transaction"));
        vm.expectRevert(DeployBlitz.InvalidReceipt.selector);
        script.manifest(valid, SIGNER);
        script.setConstructorTx(txHash);
        string memory manifest = script.manifest(valid, SIGNER);
        assertEq(vm.parseJsonUint(manifest, ".chainId"), 5042002);
        assertEq(vm.parseJsonUint(manifest, ".startBlock"), 99);
        assertEq(vm.parseJsonAddress(manifest, ".addresses.blitz"), address(blitz));
        assertEq(vm.parseJsonAddress(manifest, ".config.usdc"), ARC_USDC);
        assertEq(vm.parseJsonUint(manifest, ".config.genesis"), blitz.GENESIS());
        assertEq(vm.parseJsonAddress(manifest, ".config.initialSigner"), SIGNER);
        assertEq(vm.parseJsonBytes32(manifest, ".deploymentTx"), txHash);

        string memory failed = _receipt(blitz, txHash, "0x0");
        vm.expectRevert(DeployBlitz.InvalidReceipt.selector);
        script.manifest(failed, SIGNER);
        vm.expectRevert(DeployBlitz.DeploymentMismatch.selector);
        script.manifest(valid, address(0xB1173));
    }

    function _receipt(KismetBlitz blitz, bytes32 txHash, string memory status) private pure returns (string memory) {
        string memory deployed = vm.toString(address(blitz));
        string memory hash = vm.toString(txHash);
        return string.concat(
            '{"chain":5042002,"pending":[],"transactions":[{"transactionType":"CREATE","contractName":"KismetBlitz","contractAddress":"',
            deployed,
            '","hash":"',
            hash,
            '"}],"receipts":[{"status":"',
            status,
            '","blockNumber":"0x63",',
            '"transactionHash":"',
            hash,
            '","contractAddress":"',
            deployed,
            '"}]}'
        );
    }

    function test_ArcRejectsReuseOfExistingHotWalletAsSigner() public {
        vm.chainId(5042002);
        string memory existing = vm.readFile("deployments/5042002.json");
        address hotWallet = vm.parseJsonAddress(existing, ".config.hotWallet");
        DeployBlitz script = new DeployBlitz();
        vm.expectRevert(DeployBlitz.InvalidSigner.selector);
        script.run(hotWallet);
    }

    function test_UnknownDeploymentChainAndZeroSignerRevert() public {
        DeployBlitz script = new DeployBlitz();
        vm.chainId(1);
        vm.expectRevert(DeployBlitz.UnsupportedChain.selector);
        script.run(SIGNER);
        vm.chainId(31337);
        vm.expectRevert(DeployBlitz.InvalidSigner.selector);
        script.run(address(0));
    }
}
