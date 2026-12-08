// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {Script, console2} from "forge-std/Script.sol";
import {Vm} from "forge-std/Vm.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {KismetBlitz} from "../src/kismet/blitz/KismetBlitz.sol";
import {MockCollateral} from "../test/utils/MockCollateral.sol";

contract DeployBlitz is Script {
    uint256 private constant ARC_TESTNET = 5042002;
    uint256 private constant ANVIL = 31337;
    address private constant ARC_USDC = 0x3600000000000000000000000000000000000000;
    string private constant ARC_SOURCE = "deployments/5042002.json";
    string private constant ARC_TARGET = "deployments/5042002.blitz.json";
    string private constant ARC_RECEIPTS = "broadcast/DeployBlitz.s.sol/5042002/run-latest.json";

    error UnsupportedChain();
    error InvalidSigner();
    error InvalidExistingDeployment();
    error InvalidReceipt();
    error DeploymentMismatch();
    error ManifestAlreadyExists();

    /// @notice 首次开盘取脚本读取的下一 UTC 整分钟，整分钟时可立即开盘。
    /// @dev 从 Forge 的发送账户广播，只接收价格签名者的地址。
    function run(address signer) external returns (KismetBlitz blitz) {
        if (block.chainid != ARC_TESTNET && block.chainid != ANVIL) revert UnsupportedChain();
        if (signer == address(0)) revert InvalidSigner();
        KismetBlitz.DeploymentConfig memory config = _config(signer);
        address deployer = msg.sender;

        vm.startBroadcast();
        if (block.chainid == ANVIL) {
            config.usdc = IERC20(address(new MockCollateral("Mock USDC", "USDC", 6)));
            config.admin = deployer;
            config.guardian = deployer;
            config.protocolTreasury = deployer;
            config.integrator = deployer;
        }
        blitz = new KismetBlitz(config);
        vm.stopBroadcast();

        console2.log(unicode"KismetBlitz 地址", address(blitz));
        console2.log(unicode"抵押品地址", address(config.usdc));
        console2.log(unicode"创世分钟 UTC", config.genesis);
        if (block.chainid == ARC_TESTNET) console2.log(unicode"广播成功后运行 record(address) 生成清单");
    }

    /// @notice 读取成功的 Arc CREATE 回执和链上配置，再写入正式部署清单。
    function record(address signer) external {
        if (block.chainid != ARC_TESTNET) revert UnsupportedChain();
        if (signer == address(0)) revert InvalidSigner();
        if (vm.exists(ARC_TARGET)) revert ManifestAlreadyExists();

        vm.writeJson(_manifest(vm.readFile(ARC_RECEIPTS), signer), ARC_TARGET);
        console2.log(unicode"Blitz 部署清单已写入", ARC_TARGET);
    }

    function _manifest(string memory receipts, address signer) internal returns (string memory) {
        (KismetBlitz blitz, uint256 startBlock, bytes32 txHash) = _readReceipt(receipts);
        KismetBlitz.DeploymentConfig memory config = _config(signer);
        _verifyDeployment(blitz, config);
        _verifyCreationLog(startBlock, address(blitz), txHash, signer);
        config.genesis = blitz.GENESIS();

        string memory addresses = vm.serializeAddress("blitzAddresses", "blitz", address(blitz));
        string memory configJson = _serializeConfig(config);
        string memory key = "blitzManifest";
        vm.serializeUint(key, "chainId", ARC_TESTNET);
        vm.serializeUint(key, "startBlock", startBlock);
        vm.serializeBytes32(key, "deploymentTx", txHash);
        vm.serializeString(key, "addresses", addresses);
        return vm.serializeString(key, "config", configJson);
    }

    function _config(address signer) private view returns (KismetBlitz.DeploymentConfig memory config) {
        config.genesis = SafeCast.toUint64(Math.ceilDiv(block.timestamp, 60) * 60);
        config.period = 60;
        config.bettingBuffer = 2;
        config.settleMinDelay = 10;
        config.timeout = 6 hours;
        config.assets[0] = "BTC";
        config.assets[1] = "ETH";
        config.assets[2] = "SOL";
        config.pricePrecision = 1e8;
        config.priceUpperBound = 1e18;
        config.initialSigner = signer;
        if (block.chainid == ARC_TESTNET) {
            string memory existing = vm.readFile(ARC_SOURCE);
            if (
                vm.parseJsonUint(existing, ".chainId") != ARC_TESTNET
                    || vm.parseJsonAddress(existing, ".config.collateral") != ARC_USDC
            ) revert InvalidExistingDeployment();
            if (signer == vm.parseJsonAddress(existing, ".config.hotWallet")) revert InvalidSigner();
            config.usdc = IERC20(ARC_USDC);
            config.admin = vm.parseJsonAddress(existing, ".config.highPriv");
            // 旧清单通过高权限 Safe 持有 Guardian，允许后续清单显式列出专用 Guardian。
            config.guardian = vm.keyExistsJson(existing, ".config.guardian")
                ? vm.parseJsonAddress(existing, ".config.guardian")
                : config.admin;
            config.protocolTreasury = vm.parseJsonAddress(existing, ".config.treasury");
            config.integrator = vm.parseJsonAddress(existing, ".config.integrator");
        }
    }

    function _readReceipt(string memory json)
        private
        view
        returns (KismetBlitz blitz, uint256 startBlock, bytes32 txHash)
    {
        string memory transaction = ".transactions[0]";
        string memory receipt = ".receipts[0]";
        if (
            vm.parseJsonUint(json, ".chain") != ARC_TESTNET || !vm.keyExistsJson(json, ".pending")
                || vm.keyExistsJson(json, ".pending[0]") || !vm.keyExistsJson(json, transaction)
                || !vm.keyExistsJson(json, receipt) || vm.keyExistsJson(json, ".transactions[1]")
                || vm.keyExistsJson(json, ".receipts[1]")
                || keccak256(bytes(vm.parseJsonString(json, ".transactions[0].transactionType"))) != keccak256("CREATE")
                || keccak256(bytes(vm.parseJsonString(json, ".transactions[0].contractName")))
                    != keccak256("KismetBlitz") || vm.parseUint(vm.parseJsonString(json, ".receipts[0].status")) != 1
        ) revert InvalidReceipt();

        txHash = vm.parseJsonBytes32(json, ".transactions[0].hash");
        address created = vm.parseJsonAddress(json, ".transactions[0].contractAddress");
        startBlock = vm.parseUint(vm.parseJsonString(json, ".receipts[0].blockNumber"));
        if (
            txHash == bytes32(0) || txHash != vm.parseJsonBytes32(json, ".receipts[0].transactionHash")
                || created != vm.parseJsonAddress(json, ".receipts[0].contractAddress") || created.code.length == 0
                || startBlock == 0 || startBlock > block.number
        ) revert InvalidReceipt();
        blitz = KismetBlitz(created);
    }

    function _verifyCreationLog(uint256 startBlock, address deployed, bytes32 txHash, address signer) private view {
        bytes32[] memory topics = new bytes32[](4);
        topics[0] = KismetBlitz.SignerRotated.selector;
        topics[2] = bytes32(uint256(uint160(signer)));
        // 其余索引为构造事件的旧签名者零地址与生效轮 0。
        Vm.EthGetLogs[] memory logs = _creationLogs(startBlock, deployed, topics);
        if (
            logs.length != 1 || logs[0].removed || logs[0].transactionHash != txHash || logs[0].emitter != deployed
                || logs[0].blockNumber != startBlock
        ) revert InvalidReceipt();
    }

    function _creationLogs(uint256 startBlock, address deployed, bytes32[] memory topics)
        internal
        view
        virtual
        returns (Vm.EthGetLogs[] memory)
    {
        return vm.eth_getLogs(startBlock, startBlock, deployed, topics);
    }

    function _verifyDeployment(KismetBlitz blitz, KismetBlitz.DeploymentConfig memory config) private view {
        if (
            address(blitz.USDC()) != ARC_USDC || blitz.defaultAdmin() != config.admin
                || blitz.defaultAdminDelay() != 1 days || !blitz.hasRole(blitz.GUARDIAN_ROLE(), config.guardian)
                || blitz.INITIAL_SIGNER() != config.initialSigner
                || blitz.PROTOCOL_TREASURY() != config.protocolTreasury || blitz.INTEGRATOR() != config.integrator
                || blitz.PERIOD() != config.period || blitz.BETTING_BUFFER() != config.bettingBuffer
                || blitz.SETTLE_MIN_DELAY() != config.settleMinDelay || blitz.TIMEOUT() != config.timeout
                || blitz.PRICE_PRECISION() != config.pricePrecision
                || blitz.PRICE_UPPER_BOUND() != config.priceUpperBound
                || keccak256(abi.encode(blitz.assets())) != keccak256(abi.encode(config.assets))
        ) revert DeploymentMismatch();
    }

    function _serializeConfig(KismetBlitz.DeploymentConfig memory config) private pure returns (string memory) {
        string memory configType = "DeploymentConfig(address usdc,uint64 genesis,uint64 period,uint64 bettingBuffer,"
            "uint64 settleMinDelay,uint64 timeout,bytes32[3] assets,uint256 pricePrecision,uint256 priceUpperBound,"
            "address initialSigner,address protocolTreasury,address integrator,address admin,address guardian)";
        return vm.serializeJsonType(configType, abi.encode(config));
    }
}
