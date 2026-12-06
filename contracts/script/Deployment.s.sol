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
        uint256 blockNumber;
        bytes32 marketCreationCodeHash;
        Config config;
        Addresses addresses;
    }

    string private constant MANIFEST_TYPE = "Manifest(uint256 chainId,uint256 blockNumber,bytes32 marketCreationCodeHash,Config config,Addresses addresses)"
        "Addresses(address registry,address controllerImplementation,address controller,address controllerProxyAdmin,address marketCodeStore,address routerImplementation,address router,address routerProxyAdmin,address curve,address adaptor,address badge,address disputeRegistry,address lens)"
        "Config(address deployer,address highPriv,address hotWallet,address treasury,address integrator,address badgeSigner,address collateral,uint256 disputeWindow,uint48 adminDelay,uint80 protocolFeeRate,uint256 integratorFeeBps,uint256 collateralSeedMin,uint256 minBuy,uint256 maxBuy,uint256 maxPerMarket,uint256[8] curveParams)";

    function _path(string memory suffix) internal view returns (string memory) {
        return string.concat("deployments/", vm.toString(block.chainid), suffix, ".json");
    }

    function _read(string memory suffix) internal view returns (Manifest memory manifest) {
        manifest = abi.decode(vm.parseJsonType(vm.readFile(_path(suffix)), MANIFEST_TYPE), (Manifest));
        require(manifest.chainId == block.chainid, "Deployment chain mismatch");
    }

    function _write(Manifest memory manifest, string memory suffix) internal {
        vm.writeJson(vm.serializeJsonType(MANIFEST_TYPE, abi.encode(manifest)), _path(suffix));
    }

    function _verify(Manifest memory manifest) internal view {
        Addresses memory a = manifest.addresses;
        Config memory c = manifest.config;
        IDeploymentController controller = IDeploymentController(a.controller);
        KismetAdaptor adaptor = KismetAdaptor(a.adaptor);
        KismetRouter router = KismetRouter(a.router);
        KismetBadge badge = KismetBadge(a.badge);

        _verifyArcConfig(c);
        _verifyProxy(a.controller, a.controllerImplementation, a.controllerProxyAdmin, c.highPriv);
        _verifyProxy(a.router, a.routerImplementation, a.routerProxyAdmin, c.highPriv);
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
        _verifyAdmin(controller, c, "Controller");
        _verifyAdmin(IAccessControlDefaultAdminRules(a.router), c, "Router");
        _verifyAdmin(IAccessControlDefaultAdminRules(a.adaptor), c, "Adaptor");
        _verifyAdmin(IAccessControlDefaultAdminRules(a.badge), c, "Badge");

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

    function _verifyAdmin(IAccessControlDefaultAdminRules access, Config memory c, string memory name) private view {
        (address pending, uint48 schedule) = access.pendingDefaultAdmin();
        address current = access.defaultAdmin();
        require(!access.hasRole(ADMIN, c.hotWallet), "Hot wallet has admin role");
        if (current == c.highPriv) {
            require(pending == address(0) && schedule == 0, "Unexpected pending admin");
            require(access.hasRole(ADMIN, c.highPriv) && !access.hasRole(ADMIN, c.deployer), "Accepted admin mismatch");
            console2.log(name, unicode"多签已接受 DEFAULT_ADMIN，部署者已无角色");
        } else {
            require(current == c.deployer && pending == c.highPriv && schedule != 0, "Pending admin mismatch");
            require(
                access.hasRole(ADMIN, c.deployer) && !access.hasRole(ADMIN, c.highPriv), "Pending admin role mismatch"
            );
            console2.log(name, unicode"多签尚未接受 DEFAULT_ADMIN，部署者暂持管理权");
            console2.log(unicode"多签可接受的最早时间戳", uint256(schedule) + 1);
        }
    }

    function _verifyRole(IAccessControlDefaultAdminRules access, bytes32 role, Config memory c, address expected)
        private
        view
    {
        require(access.hasRole(role, expected), "Required role missing");
        require(!access.hasRole(role, c.deployer), "Deployer retains operational role");
        address unexpected = expected == c.highPriv ? c.hotWallet : c.highPriv;
        require(!access.hasRole(role, unexpected), "Role assigned to wrong account");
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
