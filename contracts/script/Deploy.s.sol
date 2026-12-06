// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {console2} from "forge-std/Script.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {TransparentUpgradeableProxy} from "@openzeppelin/contracts/proxy/transparent/TransparentUpgradeableProxy.sol";
import {KismetAdaptor} from "../src/kismet/KismetAdaptor.sol";
import {KismetRouter} from "../src/kismet/KismetRouter.sol";
import {KismetBadge} from "../src/kismet/KismetBadge.sol";
import {Deployment, IDeploymentController} from "./Deployment.s.sol";

contract Deploy is Deployment {
    function run() external {
        bool drill = vm.envOr("DRILL_DEPLOYMENT", false);
        string memory suffix = drill ? DRILL_SUFFIX : "";
        uint256 deployerKey = vm.envUint("PRIVATE_KEY");
        Config memory config = _config(vm.addr(deployerKey));
        _verifyDisputeWindow(config.disputeWindow, drill);
        require(!vm.exists(_path(suffix)), "Deployment record already exists");
        bytes memory marketCode = vm.getCode(MARKET_ARTIFACT);

        vm.startBroadcast(deployerKey);
        Addresses memory addresses = _deployAndConfigure(config, marketCode);
        vm.stopBroadcast();

        vm.createDir("deployments", true);
        _write(
            Manifest(block.chainid, 0, 0, keccak256(marketCode), config, addresses), string.concat(suffix, ".pending")
        );
        console2.log(unicode"广播成功后运行 record() 写入正式部署记录");
        console2.log(unicode"在四个合约的移交时间到达后，由多签接受 DEFAULT_ADMIN");
    }

    /// @notice 广播成功后，从 Foundry 回执取区块号并重新核对链上状态。
    function record() external {
        bool drill = vm.envOr("DRILL_DEPLOYMENT", false);
        string memory suffix = drill ? DRILL_SUFFIX : "";
        string memory pendingSuffix = string.concat(suffix, ".pending");
        Manifest memory manifest = _read(pendingSuffix);
        require(!vm.exists(_path(suffix)), "Deployment record already exists");
        string memory receipts =
            vm.readFile(string.concat("broadcast/Deploy.s.sol/", vm.toString(block.chainid), "/run-latest.json"));
        (manifest.startBlock, manifest.blockNumber) = _deploymentBlocks(receipts, manifest.addresses);
        require(manifest.startBlock > 0 && manifest.blockNumber <= block.number, "Invalid deployment block");
        _verify(manifest, false, drill);
        _write(manifest, suffix);
        vm.removeFile(_path(pendingSuffix));
        console2.log(unicode"部署记录已写入", _path(suffix));
    }

    function _deployAndConfigure(Config memory config, bytes memory marketCode)
        internal
        returns (Addresses memory addresses)
    {
        addresses = _deploy(config, marketCode);
        _configure(config, addresses);
    }

    function _deploymentBlocks(string memory json, Addresses memory a)
        private
        view
        returns (uint256 earliest, uint256 latest)
    {
        earliest = type(uint256).max;
        bool foundController;
        bool foundRouter;
        uint256 i;
        for (;; ++i) {
            string memory index = string.concat("[", vm.toString(i), "]");
            string memory txPath = string.concat(".transactions", index);
            if (!vm.keyExistsJson(json, txPath)) break;
            string memory receipt = string.concat(".receipts", index);
            bytes32 txHash = vm.parseJsonBytes32(json, string.concat(txPath, ".hash"));
            require(
                txHash == vm.parseJsonBytes32(json, string.concat(receipt, ".transactionHash")),
                "Unexpected deployment receipt"
            );
            require(
                vm.parseUint(vm.parseJsonString(json, string.concat(receipt, ".status"))) == 1,
                "Deployment transaction failed"
            );
            uint256 receiptBlock = vm.parseUint(vm.parseJsonString(json, string.concat(receipt, ".blockNumber")));
            if (receiptBlock < earliest) earliest = receiptBlock;
            if (receiptBlock > latest) latest = receiptBlock;

            if (
                keccak256(bytes(vm.parseJsonString(json, string.concat(txPath, ".transactionType"))))
                    == keccak256("CREATE")
            ) {
                address deployed = vm.parseJsonAddress(json, string.concat(receipt, ".contractAddress"));
                if (deployed == a.controller) foundController = true;
                if (deployed == a.router) foundRouter = true;
            }
        }
        require(foundController && foundRouter, "Deployment receipt mismatch");
    }

    function _deploy(Config memory c, bytes memory marketCode) private returns (Addresses memory a) {
        a.registry = _createFromArtifact("Registry", "");
        a.controllerImplementation = _create(abi.encodePacked(_controllerCode(a.registry), abi.encode(marketCode)));
        a.controller = address(
            new TransparentUpgradeableProxy(
                a.controllerImplementation,
                c.highPriv,
                abi.encodeCall(
                    IDeploymentController.initialize, (c.deployer, c.treasury, c.protocolFeeRate, c.adminDelay)
                )
            )
        );
        a.controllerProxyAdmin = vm.computeCreateAddress(a.controller, 1);
        a.marketCodeStore = IDeploymentController(a.controller).FTMARKET_INIT_CODE_STORE();

        // Router 实现的 immutable 依赖 Controller 代理地址。
        a.routerImplementation = _createFromArtifact("KismetRouter", abi.encode(a.controller));
        a.router = address(
            new TransparentUpgradeableProxy(
                a.routerImplementation,
                c.highPriv,
                abi.encodeCall(KismetRouter.initialize, (c.deployer, c.integrator, c.adminDelay))
            )
        );
        a.routerProxyAdmin = vm.computeCreateAddress(a.router, 1);
        a.curve = _createFromArtifact("PowerCurve", abi.encode(c.curveParams));
        a.adaptor = _createFromArtifact("KismetAdaptor", abi.encode(a.controller, c.deployer, c.disputeWindow));
        a.badge = _createFromArtifact("KismetBadge", abi.encode(c.deployer, c.badgeSigner));
        a.disputeRegistry = _createFromArtifact("FTDisputeRegistry", abi.encode(a.controller));
        a.lens = _createFromArtifact("FTLensV2", "");
    }

    function _configure(Config memory c, Addresses memory a) private {
        IDeploymentController controller = IDeploymentController(a.controller);
        KismetRouter router = KismetRouter(a.router);
        KismetAdaptor adaptor = KismetAdaptor(a.adaptor);
        KismetBadge badge = KismetBadge(a.badge);

        controller.setAdaptor(a.adaptor);
        controller.setRouter(a.router);
        controller.grantRole(OPERATOR, c.deployer);
        controller.setWhitelistedCurve(a.curve, true);
        controller.setWhitelistedCollateral(c.collateral, true, c.collateralSeedMin);
        router.setTradeLimits(c.minBuy, c.maxBuy, c.maxPerMarket);
        router.setIntegratorConfig(c.integrator, c.integratorFeeBps);

        adaptor.grantRole(adaptor.CREATOR_ROLE(), c.hotWallet);
        adaptor.grantRole(adaptor.RESOLVER_ROLE(), c.hotWallet);
        adaptor.grantRole(adaptor.FINALISER_ROLE(), c.highPriv);
        controller.grantRole(GUARDIAN, c.highPriv);
        controller.grantRole(UNPAUSER, c.highPriv);
        controller.grantRole(OPERATOR, c.highPriv);

        controller.beginDefaultAdminTransfer(c.highPriv);
        router.beginDefaultAdminTransfer(c.highPriv);
        adaptor.beginDefaultAdminTransfer(c.highPriv);
        badge.beginDefaultAdminTransfer(c.highPriv);
        // DEFAULT_ADMIN 由多签接受时自动从部署者移除。
        controller.revokeRole(OPERATOR, c.deployer);
    }

    function _controllerCode(address registry) private view returns (bytes memory) {
        string memory artifact = vm.readFile(CONTROLLER_ARTIFACT);
        return _linkRegistry(vm.parseJsonString(artifact, ".bytecode.object"), registry);
    }

    function _createFromArtifact(string memory contractName, bytes memory args) private returns (address) {
        return _create(bytes.concat(vm.getCode(_artifactPath(contractName)), args));
    }

    function _create(bytes memory code) private returns (address deployed) {
        require(code.length <= 49_152, "Initcode exceeds EIP-3860");
        assembly ("memory-safe") {
            deployed := create(0, add(code, 0x20), mload(code))
        }
        require(deployed != address(0), "Contract creation failed");
    }

    function _config(address deployer) private view returns (Config memory c) {
        c.deployer = deployer;
        c.highPriv = vm.envAddress("HIGH_PRIV");
        c.hotWallet = vm.envAddress("HOT_WALLET");
        c.treasury = vm.envAddress("TREASURY");
        c.integrator = vm.envAddress("INTEGRATOR");
        c.badgeSigner = vm.envAddress("BADGE_SIGNER");
        require(
            c.highPriv != address(0) && c.hotWallet != address(0) && c.treasury != address(0)
                && c.integrator != address(0) && c.badgeSigner != address(0),
            "Zero deployment address"
        );
        require(
            c.highPriv != deployer && c.hotWallet != deployer && c.highPriv != c.hotWallet,
            "Deployment roles must be separate"
        );

        c.collateral = vm.envOr("COLLATERAL", ARC_USDC);
        require(
            c.collateral.code.length != 0 && IERC20Metadata(c.collateral).decimals() == 6,
            "Collateral must have six decimals"
        );
        _verifyArcConfig(c);
        c.disputeWindow = vm.envOr("DISPUTE_WINDOW", uint256(1 days));
        uint256 adminDelay = vm.envOr("ADMIN_DELAY", uint256(1 days));
        uint256 feeRate = vm.envOr("PROTOCOL_FEE_RATE", uint256(0.01 ether));
        c.integratorFeeBps = vm.envOr("INTEGRATOR_FEE_BPS", uint256(100));
        c.collateralSeedMin = vm.envOr("COLLATERAL_SEED_MIN", uint256(1e6));
        c.minBuy = vm.envOr("MIN_BUY", uint256(1e6));
        c.maxBuy = vm.envOr("MAX_BUY", uint256(500e6));
        c.maxPerMarket = vm.envOr("MAX_PER_MARKET", uint256(2_000e6));
        require(
            c.disputeWindow > 0 && c.disputeWindow <= type(uint96).max
                && adminDelay <= type(uint48).max - block.timestamp,
            "Invalid deployment delays"
        );
        require(feeRate <= 0.2 ether && c.integratorFeeBps <= 1_000, "Invalid fee rates");
        require(c.minBuy > 0 && c.minBuy <= c.maxBuy && c.maxBuy <= c.maxPerMarket, "Invalid trade limits");
        c.adminDelay = uint48(adminDelay);
        c.protocolFeeRate = uint80(feeRate);

        // 参数沿用 42 上游 deployments/56-core.json 的 PowerCurve[0]，与 V2Fixture 一致。
        c.curveParams[0] = vm.envOr("CURVE_C1", uint256(0.75 ether));
        c.curveParams[1] = vm.envOr("CURVE_C2", uint256(2_000_000 ether));
        c.curveParams[2] = vm.envOr("CURVE_START", uint256(8_888_888_888_888_888_888));
        c.curveParams[3] = vm.envOr("CURVE_TIME_KINK", uint256(0.5 ether));
        c.curveParams[4] = vm.envOr("CURVE_TIME_EXPONENT", uint256(5 ether));
        c.curveParams[5] = vm.envOr("CURVE_GROWTH_C1", uint256(0.0567 ether));
        c.curveParams[6] = vm.envOr("CURVE_GROWTH_C2", uint256(1.59 ether));
        c.curveParams[7] = vm.envOr("CURVE_TICK", uint256(0.01 ether));
        require(
            c.curveParams[3] > 0 && c.curveParams[3] < 1 ether && c.curveParams[7] > 0, "Invalid curve kink or tick"
        );
    }
}
