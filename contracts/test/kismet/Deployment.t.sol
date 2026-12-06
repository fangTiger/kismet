// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {
    IAccessControlDefaultAdminRules
} from "@openzeppelin/contracts/access/extensions/IAccessControlDefaultAdminRules.sol";
import {FTRouterV2} from "@ft/src/FTRouterV2.sol";
import {Deploy} from "../../script/Deploy.s.sol";
import {Deployment, IDeploymentController} from "../../script/Deployment.s.sol";
import {Verify} from "../../script/Verify.s.sol";
import {MockCollateral} from "../utils/MockCollateral.sol";

contract DeployFixture is Deploy {
    function deploy(Config memory config) external returns (Manifest memory) {
        bytes memory marketCode = vm.getCode(MARKET_ARTIFACT);
        vm.startPrank(config.deployer);
        Addresses memory addresses = _deployAndConfigure(config, marketCode);
        vm.stopPrank();
        return Manifest(block.chainid, block.number, block.number, keccak256(marketCode), config, addresses);
    }

    function checkArcDeployment(Config memory config) external view {
        _verifyArcConfig(config);
    }
}

contract VerifyFixture is Verify {
    Manifest private deployment;
    Vm.Log private grant;
    uint256 private grantBlock;
    uint256 private span = 10_000;

    function setDeployment(Manifest memory manifest) external {
        deployment = manifest;
    }

    function setGrantLog(Vm.Log memory entry, uint256 atBlock) external {
        require(entry.topics[0] == ROLE_GRANTED, "Expected RoleGranted event");
        grant = entry;
        grantBlock = atBlock;
    }

    function setSpan(uint256 span_) external {
        span = span_;
    }

    function _read(string memory) internal view override returns (Manifest memory) {
        return deployment;
    }

    function _logBlockSpan() internal view override returns (uint256) {
        return span;
    }

    function _roleGrantLogs(address target, uint256 first, uint256 last)
        internal
        view
        override
        returns (Vm.EthGetLogs[] memory entries)
    {
        require(first >= deployment.startBlock, "Query starts before deployment");
        require((first - deployment.startBlock) % span == 0, "Wrong batch start");
        uint256 expectedLast = first + span - 1;
        require(last == (expectedLast < block.number ? expectedLast : block.number), "Wrong batch end");
        if (target != grant.emitter || grantBlock < first || grantBlock > last) return new Vm.EthGetLogs[](0);
        entries = new Vm.EthGetLogs[](1);
        entries[0].emitter = grant.emitter;
        entries[0].topics = grant.topics;
        entries[0].blockNumber = uint64(grantBlock);
    }
}

contract DeploymentTest is Test {
    bytes32 private constant IMPLEMENTATION_SLOT = 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc;
    DeployFixture private deployer;
    VerifyFixture private verifier;
    Deployment.Config private config;

    function setUp() public {
        vm.roll(10);
        vm.warp(1_800_000_000);
        deployer = new DeployFixture();
        verifier = new VerifyFixture();
        config.deployer = makeAddr("deployer");
        config.highPriv = makeAddr("high privilege");
        config.hotWallet = makeAddr("hot wallet");
        config.treasury = makeAddr("treasury");
        config.integrator = makeAddr("integrator");
        config.badgeSigner = makeAddr("badge signer");
        config.collateral = address(new MockCollateral("Mock USDC", "mUSDC", 6));
        config.disputeWindow = 1 days;
        config.adminDelay = 1 days;
        config.protocolFeeRate = 0.01 ether;
        config.integratorFeeBps = 100;
        config.collateralSeedMin = 1e6;
        config.minBuy = 1e6;
        config.maxBuy = 500e6;
        config.maxPerMarket = 2000e6;
        config.curveParams = [
            uint256(0.75 ether),
            2_000_000 ether,
            8_888_888_888_888_888_888,
            0.5 ether,
            5 ether,
            0.0567 ether,
            1.59 ether,
            0.01 ether
        ];
    }

    function test_VerifyStrictReleaseAfterAdminAcceptance() public {
        Deployment.Manifest memory manifest = deployer.deploy(config);
        _acceptTransfers(manifest);
        verifier.setDeployment(manifest);
        verifier.run();
    }

    function test_VerifyStrictRejectsPendingAdminTransfer() public {
        verifier.setDeployment(deployer.deploy(config));
        verifier.intermediate();
        vm.expectRevert(bytes("Controller: DEFAULT_ADMIN transfer not accepted"));
        verifier.run();
    }

    function test_VerifyRejectsModifiedMarketCodeEvenWhenRecordMatches() public {
        Deployment.Manifest memory manifest = deployer.deploy(config);
        _acceptTransfers(manifest);
        bytes memory code = bytes.concat(vm.getCode("out/FTMarketV2.sol/FTMarketV2.json"), hex"00");
        vm.etch(manifest.addresses.marketCodeStore, bytes.concat(hex"00", code));
        manifest.marketCreationCodeHash = keccak256(code);
        verifier.setDeployment(manifest);

        vm.expectRevert(bytes("Market creation code differs from local FTMarketV2 artifact"));
        verifier.run();
    }

    function test_VerifyRejectsShortWindowInReleaseRecord() public {
        config.disputeWindow = 60 seconds;
        Deployment.Manifest memory manifest = deployer.deploy(config);
        _acceptTransfers(manifest);
        verifier.setDeployment(manifest);

        vm.expectRevert(bytes("Release dispute window must be 24 hours"));
        verifier.run();
    }

    function test_VerifyRejectsFTRouterV2AsRouterImplementationEvenWhenRecordMatches() public {
        Deployment.Manifest memory manifest = deployer.deploy(config);
        _acceptTransfers(manifest);
        address wrongRouter = address(new FTRouterV2(manifest.addresses.controller));
        vm.store(manifest.addresses.router, IMPLEMENTATION_SLOT, bytes32(uint256(uint160(wrongRouter))));
        manifest.addresses.routerImplementation = wrongRouter;
        verifier.setDeployment(manifest);

        vm.expectRevert(bytes("Router runtime code differs from local KismetRouter artifact"));
        verifier.run();
    }

    function test_VerifyRejectsDirectRegistrationOfFTRouterV2() public {
        Deployment.Manifest memory manifest = deployer.deploy(config);
        _acceptTransfers(manifest);
        address wrongRouter = address(new FTRouterV2(manifest.addresses.controller));
        vm.prank(config.highPriv);
        IDeploymentController(manifest.addresses.controller).setRouter(wrongRouter);
        verifier.setDeployment(manifest);

        vm.expectRevert(bytes("Controller registration mismatch"));
        verifier.run();
    }

    function test_VerifyStrictRejectsUnlistedRoleUntilRevoked() public {
        Deployment.Manifest memory manifest = deployer.deploy(config);
        _acceptTransfers(manifest);
        verifier.setDeployment(manifest);
        address outsider = makeAddr("unlisted holder");
        Deployment.Addresses memory a = manifest.addresses;
        _checkUnlistedGrant(a.controller, keccak256("OPERATOR_ROLE"), outsider, block.number);
        _checkUnlistedGrant(a.router, keccak256("OPERATOR_ROLE"), config.highPriv, block.number);
        _checkUnlistedGrant(a.adaptor, keccak256("RESOLVER_ROLE"), outsider, block.number);
        _checkUnlistedGrant(a.badge, keccak256("EXTRA_ROLE"), outsider, block.number);
    }

    function test_VerifyStrictScansInclusiveBatchesFromDeploymentStart() public {
        Deployment.Manifest memory manifest = deployer.deploy(config);
        _acceptTransfers(manifest);
        manifest.blockNumber = 15;
        verifier.setDeployment(manifest);
        vm.roll(16);
        verifier.setSpan(2);

        address badge = manifest.addresses.badge;
        address outsider = makeAddr("unlisted holder");
        bytes32 extraRole = keccak256("EXTRA_ROLE");
        // 检查部署起点、完整分页的接缝以及最后一个不足跨度的分页。
        _checkUnlistedGrant(badge, extraRole, outsider, 10);
        _checkUnlistedGrant(badge, extraRole, outsider, 11);
        _checkUnlistedGrant(badge, extraRole, outsider, 12);
        _checkUnlistedGrant(badge, extraRole, outsider, 16);
    }

    function test_VerifyStrictRejectsZeroLogBlockSpan() public {
        Deployment.Manifest memory manifest = deployer.deploy(config);
        _acceptTransfers(manifest);
        verifier.setDeployment(manifest);
        verifier.setSpan(0);
        vm.expectRevert(bytes("VERIFY_LOG_BLOCK_SPAN must be positive"));
        verifier.run();
    }

    function test_ArcDeploymentRejectsExternallyOwnedHighPriv() public {
        vm.chainId(5_042_002);
        config.collateral = 0x3600000000000000000000000000000000000000;
        vm.expectRevert(bytes("HIGH_PRIV must be a deployed Safe"));
        deployer.checkArcDeployment(config);
    }

    function _checkUnlistedGrant(address target, bytes32 role, address account, uint256 atBlock) private {
        IAccessControlDefaultAdminRules access = IAccessControlDefaultAdminRules(target);
        vm.recordLogs();
        vm.prank(config.highPriv);
        access.grantRole(role, account);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 1);
        verifier.setGrantLog(logs[0], atBlock);
        vm.expectRevert(
            bytes(
                string.concat(
                    "Unexpected role ", vm.toString(role), " holder ", vm.toString(account), " on ", vm.toString(target)
                )
            )
        );
        verifier.run();

        vm.prank(config.highPriv);
        access.revokeRole(role, account);
        verifier.run();
    }

    function _acceptTransfers(Deployment.Manifest memory manifest) private {
        vm.warp(block.timestamp + 1 days + 1);
        vm.startPrank(manifest.config.highPriv);
        IAccessControlDefaultAdminRules(manifest.addresses.controller).acceptDefaultAdminTransfer();
        IAccessControlDefaultAdminRules(manifest.addresses.router).acceptDefaultAdminTransfer();
        IAccessControlDefaultAdminRules(manifest.addresses.adaptor).acceptDefaultAdminTransfer();
        IAccessControlDefaultAdminRules(manifest.addresses.badge).acceptDefaultAdminTransfer();
        vm.stopPrank();
    }
}
