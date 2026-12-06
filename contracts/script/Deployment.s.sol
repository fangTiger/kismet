// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {Script, console2} from "forge-std/Script.sol";
import {
    IAccessControlDefaultAdminRules
} from "@openzeppelin/contracts/access/extensions/IAccessControlDefaultAdminRules.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {ProxyAdmin} from "@openzeppelin/contracts/proxy/transparent/ProxyAdmin.sol";
import {SlotDerivation} from "@openzeppelin/contracts/utils/SlotDerivation.sol";
import {SSTORE2} from "@solady/utils/SSTORE2.sol";
import {IFTControllerV2} from "@ft/src/interfaces/IFTControllerV2.sol";
import {FTDisputeRegistry} from "@ft/src/adaptors/FTDisputeRegistry.sol";
import {PowerCurve} from "@ft/src/curves/PowerCurve.sol";
import {KismetRouter} from "../src/kismet/KismetRouter.sol";
import {KismetAdaptor} from "../src/kismet/KismetAdaptor.sol";
import {KismetBadge} from "../src/kismet/KismetBadge.sol";

interface IDeploymentController is IFTControllerV2, IAccessControlDefaultAdminRules {
    function initialize(address admin, address treasury, uint80 feeRate, uint48 delay) external;
    function setWhitelistedCurve(address curve, bool whitelist) external;
    function setWhitelistedCollateral(address collateral, bool whitelist, uint256 seedMin) external;
    function FTMARKET_INIT_CODE_STORE() external view returns (address);
}

interface ISafe {
    function masterCopy() external view returns (address);
    function getThreshold() external view returns (uint256);
}

abstract contract Deployment is Script {
    uint256 internal constant ARC_TESTNET_CHAIN_ID = 5_042_002;
    address internal constant ARC_USDC = 0x3600000000000000000000000000000000000000;
    address private constant SAFE_SINGLETON = 0x41675C099F32341bf84BFc5382aF534df5C7461a;
    bytes32 internal constant IMPLEMENTATION_SLOT = 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc;
    bytes32 internal constant ADMIN_SLOT = 0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103;
    bytes32 internal constant ADMIN = bytes32(0);
    bytes32 internal constant OPERATOR = keccak256("OPERATOR_ROLE");
    bytes32 internal constant GUARDIAN = keccak256("GUARDIAN_ROLE");
    bytes32 internal constant UNPAUSER = keccak256("UNPAUSER_ROLE");
    string internal constant MARKET_ARTIFACT = "out/FTMarketV2.sol/FTMarketV2.json";
    string internal constant CONTROLLER_ARTIFACT = "out/FTControllerV2.sol/FTControllerV2.json";
    string internal constant DRILL_SUFFIX = ".drill";
    string private constant REGISTRY_FQN = "src/ft/controllerv2/Registry.sol:Registry";

    struct Config {
        address deployer;
        address highPriv;
        address hotWallet;
        address treasury;
        address integrator;
        address badgeSigner;
        address collateral;
        uint256 disputeWindow;
        uint48 adminDelay;
        uint80 protocolFeeRate;
        uint256 integratorFeeBps;
        uint256 collateralSeedMin;
        uint256 minBuy;
        uint256 maxBuy;
        uint256 maxPerMarket;
        uint256[8] curveParams;
    }

    struct Addresses {
        address registry;
        address controllerImplementation;
        address controller;
        address controllerProxyAdmin;
        address marketCodeStore;
        address routerImplementation;
        address router;
        address routerProxyAdmin;
        address curve;
        address adaptor;
        address badge;
        address disputeRegistry;
        address lens;
    }

    struct Manifest {
        uint256 chainId;
        uint256 startBlock;
        uint256 blockNumber;
        bytes32 marketCreationCodeHash;
        Config config;
        Addresses addresses;
    }

    struct BytecodeRange {
        uint256 start;
        uint256 length;
    }

    string private constant MANIFEST_TYPE = "Manifest(uint256 chainId,uint256 startBlock,uint256 blockNumber,bytes32 marketCreationCodeHash,Config config,Addresses addresses)"
        "Addresses(address registry,address controllerImplementation,address controller,address controllerProxyAdmin,address marketCodeStore,address routerImplementation,address router,address routerProxyAdmin,address curve,address adaptor,address badge,address disputeRegistry,address lens)"
        "Config(address deployer,address highPriv,address hotWallet,address treasury,address integrator,address badgeSigner,address collateral,uint256 disputeWindow,uint48 adminDelay,uint80 protocolFeeRate,uint256 integratorFeeBps,uint256 collateralSeedMin,uint256 minBuy,uint256 maxBuy,uint256 maxPerMarket,uint256[8] curveParams)";

    function _path(string memory suffix) internal view returns (string memory) {
        return string.concat("deployments/", vm.toString(block.chainid), suffix, ".json");
    }

    function _read(string memory suffix) internal view virtual returns (Manifest memory manifest) {
        string memory json = vm.readFile(_path(suffix));
        require(vm.keyExistsJson(json, ".startBlock"), "Deployment record missing startBlock");
        manifest = abi.decode(vm.parseJsonType(json, MANIFEST_TYPE), (Manifest));
        require(manifest.chainId == block.chainid, "Deployment chain mismatch");
    }

    function _write(Manifest memory manifest, string memory suffix) internal {
        vm.writeJson(vm.serializeJsonType(MANIFEST_TYPE, abi.encode(manifest)), _path(suffix));
    }

    function _verify(Manifest memory manifest, bool strict, bool drill) internal view {
        Addresses memory a = manifest.addresses;
        Config memory c = manifest.config;
        IDeploymentController controller = IDeploymentController(a.controller);
        KismetAdaptor adaptor = KismetAdaptor(a.adaptor);
        KismetRouter router = KismetRouter(a.router);
        KismetBadge badge = KismetBadge(a.badge);

        _verifyDisputeWindow(c.disputeWindow, drill);
        _verifyArcConfig(c);
        _verifyProxy(a.controller, a.controllerImplementation, a.controllerProxyAdmin, c.highPriv);
        _verifyProxy(a.router, a.routerImplementation, a.routerProxyAdmin, c.highPriv);
        _verifyRuntimeCode(a);
        require(a.registry.code.length > 0 && a.lens.code.length > 0, "Registry or Lens missing");
        address marketCodeStore = controller.FTMARKET_INIT_CODE_STORE();
        require(marketCodeStore == a.marketCodeStore, "Market code store mismatch");
        bytes32 marketCodeHash = keccak256(SSTORE2.read(marketCodeStore));
        require(
            marketCodeHash == keccak256(vm.getCode(MARKET_ARTIFACT)),
            "Market creation code differs from local FTMarketV2 artifact"
        );
        require(marketCodeHash == manifest.marketCreationCodeHash, "Market code mismatch");
        require(
            controller.adaptor() == a.adaptor && controller.router() == a.router, "Controller registration mismatch"
        );
        require(router.controllerV2() == a.controller, "Router controller mismatch");
        require(address(adaptor.controller()) == a.controller, "Adaptor controller mismatch");
        require(
            address(FTDisputeRegistry(a.disputeRegistry).controllerV2()) == a.controller, "Dispute controller mismatch"
        );
        require(adaptor.DISPUTE_WINDOW() == c.disputeWindow, "Dispute window mismatch");
        require(badge.signer() == c.badgeSigner, "Badge signer mismatch");

        require(
            controller.defaultAdminDelay() == c.adminDelay && router.defaultAdminDelay() == c.adminDelay,
            "Admin delay mismatch"
        );
        require(
            adaptor.defaultAdminDelay() == 1 days && badge.defaultAdminDelay() == 1 days,
            "Adaptor or Badge admin delay mismatch"
        );
        _verifyAdmin(controller, c, "Controller", strict);
        _verifyAdmin(IAccessControlDefaultAdminRules(a.router), c, "Router", strict);
        _verifyAdmin(IAccessControlDefaultAdminRules(a.adaptor), c, "Adaptor", strict);
        _verifyAdmin(IAccessControlDefaultAdminRules(a.badge), c, "Badge", strict);

        _verifyRole(controller, OPERATOR, c, c.highPriv);
        _verifyRole(controller, GUARDIAN, c, c.highPriv);
        _verifyRole(controller, UNPAUSER, c, c.highPriv);
        _verifyRole(IAccessControlDefaultAdminRules(a.adaptor), adaptor.CREATOR_ROLE(), c, c.hotWallet);
        _verifyRole(IAccessControlDefaultAdminRules(a.adaptor), adaptor.RESOLVER_ROLE(), c, c.hotWallet);
        _verifyRole(IAccessControlDefaultAdminRules(a.adaptor), adaptor.FINALISER_ROLE(), c, c.highPriv);

        _verifyGovernance(controller, c, a.curve);
        _verifyRouter(router, c);
        _verifyCurve(PowerCurve(a.curve), c.curveParams);
    }

    function _verifyDisputeWindow(uint256 window, bool drill) internal pure {
        if (drill) {
            require(window > 0 && window < 1 days, "Drill dispute window must be shorter than 24 hours");
        } else {
            require(window == 1 days, "Release dispute window must be 24 hours");
        }
    }

    function _linkRegistry(string memory bytecode, address registry) internal pure returns (bytes memory) {
        bytes memory hash = abi.encodePacked(bytes17(keccak256(bytes(REGISTRY_FQN))));
        string memory placeholder = string.concat("__$", vm.replace(vm.toString(hash), "0x", ""), "$__");
        string memory linked = vm.replace(bytecode, placeholder, vm.replace(vm.toString(registry), "0x", ""));
        require(keccak256(bytes(linked)) != keccak256(bytes(bytecode)), "Registry link reference missing");
        return vm.parseBytes(linked);
    }

    function _verifyRuntimeCode(Addresses memory a) private view {
        string memory controllerArtifact = vm.readFile(CONTROLLER_ARTIFACT);
        bytes memory controllerCode =
            _linkRegistry(vm.parseJsonString(controllerArtifact, ".deployedBytecode.object"), a.registry);
        require(
            _matchesRuntime(a.controllerImplementation, controllerArtifact, controllerCode),
            "Controller runtime code differs from local FTControllerV2 artifact"
        );
        _verifyRuntime(a.routerImplementation, "KismetRouter", "Router");
        _verifyRuntime(a.adaptor, "KismetAdaptor", "Adaptor");
        _verifyRuntime(a.badge, "KismetBadge", "Badge");
        _verifyRuntime(a.disputeRegistry, "FTDisputeRegistry", "DisputeRegistry");
        _verifyRuntime(a.curve, "PowerCurve", "PowerCurve");
    }

    function _verifyRuntime(address deployed, string memory contractName, string memory label) private view {
        string memory artifact = vm.readFile(_artifactPath(contractName));
        bytes memory expected = vm.parseJsonBytes(artifact, ".deployedBytecode.object");
        require(
            _matchesRuntime(deployed, artifact, expected),
            string.concat(label, " runtime code differs from local ", contractName, " artifact")
        );
    }

    function _artifactPath(string memory contractName) internal pure returns (string memory) {
        return string.concat("out/", contractName, ".sol/", contractName, ".json");
    }

    function _matchesRuntime(address deployed, string memory artifact, bytes memory expected)
        private
        view
        returns (bool)
    {
        bytes memory actual = deployed.code;
        if (actual.length != expected.length || actual.length == 0) return false;

        // 编译产物用零值占位。只归零编译器声明的位置，并检查同一个 immutable 的各处值一致。
        string memory refsPath = ".deployedBytecode.immutableReferences";
        string[] memory refs = vm.parseJsonKeys(artifact, refsPath);
        for (uint256 i; i < refs.length; ++i) {
            string memory refPath = string.concat(refsPath, "['", refs[i], "']");
            BytecodeRange[] memory locations = abi.decode(
                vm.parseJsonTypeArray(artifact, refPath, "BytecodeRange(uint256 start,uint256 length)"),
                (BytecodeRange[])
            );
            bytes32 firstValue;
            for (uint256 j; j < locations.length; ++j) {
                BytecodeRange memory location = locations[j];
                require(location.length == 32 && location.start + 32 <= actual.length, "Invalid immutable range");
                uint256 offset = location.start;
                bytes32 value;
                assembly ("memory-safe") {
                    let position := add(add(actual, 32), offset)
                    value := mload(position)
                    mstore(position, 0)
                }
                if (j == 0) firstValue = value;
                else if (value != firstValue) return false;
            }
        }
        return keccak256(actual) == keccak256(expected);
    }

    function _verifyArcConfig(Config memory c) internal view {
        if (block.chainid != ARC_TESTNET_CHAIN_ID) return;
        require(c.collateral == ARC_USDC, "Arc deployment requires Arc USDC");

        require(c.highPriv.code.length > 0, "HIGH_PRIV must be a deployed Safe");
        ISafe safe = ISafe(c.highPriv);
        require(
            safe.masterCopy() == SAFE_SINGLETON && safe.getThreshold() >= 2,
            "HIGH_PRIV must be an initialized Safe v1.4.1 multisig"
        );
    }

    function _verifyProxy(address proxy, address implementation, address admin, address highPriv) private view {
        require(implementation.code.length != 0, "Proxy implementation missing");
        require(
            address(uint160(uint256(vm.load(proxy, IMPLEMENTATION_SLOT)))) == implementation,
            "Proxy implementation mismatch"
        );
        require(address(uint160(uint256(vm.load(proxy, ADMIN_SLOT)))) == admin, "ProxyAdmin address mismatch");
        require(ProxyAdmin(admin).owner() == highPriv, "ProxyAdmin owner mismatch");
    }

    function _verifyAdmin(IAccessControlDefaultAdminRules access, Config memory c, string memory name, bool strict)
        private
        view
    {
        (address pending, uint48 schedule) = access.pendingDefaultAdmin();
        address current = access.defaultAdmin();
        require(!access.hasRole(ADMIN, c.hotWallet), "Hot wallet has admin role");
        if (current == c.highPriv) {
            require(pending == address(0) && schedule == 0, "Unexpected pending admin");
            require(access.hasRole(ADMIN, c.highPriv), "Accepted admin mismatch");
            require(!access.hasRole(ADMIN, c.deployer), string.concat(name, ": deployer retains DEFAULT_ADMIN"));
            console2.log(name, unicode"多签已接受 DEFAULT_ADMIN");
        } else {
            require(current == c.deployer && pending == c.highPriv && schedule != 0, "Pending admin mismatch");
            require(
                access.hasRole(ADMIN, c.deployer) && !access.hasRole(ADMIN, c.highPriv), "Pending admin role mismatch"
            );
            require(!strict, string.concat(name, ": DEFAULT_ADMIN transfer not accepted"));
            console2.log(name, unicode"多签尚未接受 DEFAULT_ADMIN，部署者暂持管理权");
            console2.log(unicode"多签可接受的最早时间戳", uint256(schedule) + 1);
        }
    }

    function _verifyRole(IAccessControlDefaultAdminRules access, bytes32 role, Config memory c, address expected)
        private
        view
    {
        require(access.hasRole(role, expected), "Required role missing");
        _rejectUnexpectedHolder(access, role, c.deployer);
        address unexpected = expected == c.highPriv ? c.hotWallet : c.highPriv;
        _rejectUnexpectedHolder(access, role, unexpected);
    }

    function _rejectUnexpectedHolder(IAccessControlDefaultAdminRules access, bytes32 role, address account)
        private
        view
    {
        if (access.hasRole(role, account)) _revertUnexpectedRole(address(access), role, account);
    }

    function _revertUnexpectedRole(address target, bytes32 role, address account) internal pure {
        revert(
            string.concat(
                "Unexpected role ", vm.toString(role), " holder ", vm.toString(account), " on ", vm.toString(target)
            )
        );
    }

    function _verifyGovernance(IDeploymentController controller, Config memory c, address curve) private view {
        // 读取 ControllerStorage.GovernanceStorage 中无外部 getter 的配置。
        bytes32 base = SlotDerivation.erc7201Slot("fortytwo.storage.Governance");
        uint256 packed = uint256(vm.load(address(controller), base));
        require(address(uint160(packed)) == c.treasury, "Treasury mismatch");
        require(controller.getDefaultFeeRate() == c.protocolFeeRate, "Protocol fee mismatch");
        require(!controller.isPaused(), "Controller paused");

        bytes32 collateralSlot = SlotDerivation.deriveMapping(bytes32(uint256(base) + 2), c.collateral);
        require(
            uint256(vm.load(address(controller), collateralSlot)) == c.collateralSeedMin,
            "Collateral seed minimum mismatch"
        );
        require(
            uint256(vm.load(address(controller), bytes32(uint256(collateralSlot) + 1))) == 1,
            "Collateral not whitelisted"
        );
        require(IERC20Metadata(c.collateral).decimals() == 6, "Collateral must have six decimals");
        bytes32 curveSlot = SlotDerivation.deriveMapping(bytes32(uint256(base) + 3), curve);
        require(uint256(vm.load(address(controller), curveSlot)) == 1, "Curve not whitelisted");
    }

    function _verifyRouter(KismetRouter router, Config memory c) private view {
        (uint256 minBuy, uint256 maxBuy, uint256 maxMarket) = router.tradeLimits();
        require(minBuy == c.minBuy && maxBuy == c.maxBuy && maxMarket == c.maxPerMarket, "Trade limits mismatch");
        (address integrator, uint256 feeBps) = router.integratorConfig();
        require(integrator == c.integrator && feeBps == c.integratorFeeBps, "Integrator mismatch");
    }

    function _verifyCurve(PowerCurve curve, uint256[8] memory p) private view {
        require(
            curve.c1() == p[0] && curve.c2() == p[1] && curve.start() == p[2] && curve.timeKink() == p[3],
            "Curve base parameters mismatch"
        );
        require(
            curve.timeExponent() == p[4] && curve.growthC1() == p[5] && curve.growthC2() == p[6]
                && curve.tick() == p[7],
            "Curve time parameters mismatch"
        );
    }
}
