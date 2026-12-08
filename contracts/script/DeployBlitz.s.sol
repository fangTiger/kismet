// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {Script, console2} from "forge-std/Script.sol";
import {Vm} from "forge-std/Vm.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {KismetBlitz} from "../src/kismet/blitz/KismetBlitz.sol";
import {MockCollateral} from "../test/utils/MockCollateral.sol";

interface IBlitzSafe {
    function masterCopy() external view returns (address);
    function VERSION() external view returns (string memory);
    function getThreshold() external view returns (uint256);
    function getOwners() external view returns (address[] memory);
}

interface IBlitzSafeProxyFactory {
    function proxyCreationCode() external view returns (bytes memory);
}

contract DeployBlitz is Script {
    uint256 private constant ARC_TESTNET = 5042002;
    uint256 private constant ANVIL = 31337;
    address private constant ARC_USDC = 0x3600000000000000000000000000000000000000;
    address private constant SAFE_SINGLETON = 0x41675C099F32341bf84BFc5382aF534df5C7461a;
    address private constant SAFE_PROXY_FACTORY = 0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67;
    string private constant ARC_SOURCE = "deployments/5042002.json";
    string private constant ARC_TARGET = "deployments/5042002.blitz.json";
    string private constant ARC_RECEIPTS = "broadcast/DeployBlitz.s.sol/5042002/run-latest.json";
    string private constant BLITZ_ARTIFACT = "out/KismetBlitz.sol/KismetBlitz.json";

    struct Creation {
        KismetBlitz blitz;
        uint256 startBlock;
        bytes32 txHash;
        bytes32 blockHash;
    }

    struct ImmutableReference {
        uint256 length;
        uint256 start;
    }

    error UnsupportedChain();
    error InvalidSigner();
    error InvalidGuardian();
    error InvalidSafe();
    error InvalidExistingDeployment();
    error InvalidReceipt();
    error DeploymentMismatch();
    error ManifestAlreadyExists();

    /// @notice 首次开盘取脚本读取的下一 UTC 整分钟，整分钟时可立即开盘。
    function run(address signer, address guardian) external returns (KismetBlitz blitz) {
        if (block.chainid != ARC_TESTNET && block.chainid != ANVIL) revert UnsupportedChain();
        (KismetBlitz.DeploymentConfig memory config, address deployer) = _config(signer, guardian);

        vm.startBroadcast(deployer);
        if (block.chainid == ANVIL) {
            config.usdc = IERC20(address(new MockCollateral("Mock USDC", "USDC", 6)));
        }
        blitz = new KismetBlitz(config);
        vm.stopBroadcast();

        console2.log(unicode"KismetBlitz 地址", address(blitz));
        console2.log(unicode"抵押品地址", address(config.usdc));
        console2.log(unicode"创世分钟 UTC", config.genesis);
        if (block.chainid == ARC_TESTNET) {
            console2.log(unicode"广播成功后运行 record(address,address) 生成清单");
        }
    }

    /// @notice 读取成功的 Arc CREATE 回执和链上配置，再写入正式部署清单。
    function record(address signer, address guardian) external {
        if (block.chainid != ARC_TESTNET) revert UnsupportedChain();
        if (vm.exists(ARC_TARGET)) revert ManifestAlreadyExists();

        vm.writeJson(_manifest(vm.readFile(ARC_RECEIPTS), signer, guardian), ARC_TARGET);
        console2.log(unicode"Blitz 部署清单已写入", ARC_TARGET);
    }

    function _manifest(string memory receipts, address signer, address guardian) internal returns (string memory) {
        Creation memory creation = _readReceipt(receipts);
        (KismetBlitz.DeploymentConfig memory config, address deployer) = _config(signer, guardian);
        config.genesis = creation.blitz.GENESIS();
        _verifyRpcCreation(creation, deployer, config);
        _verifyRuntime(creation.blitz, config);
        _verifyDeployment(creation.blitz, config);
        _verifyCreationLog(creation, signer);

        string memory addresses = vm.serializeAddress("blitzAddresses", "blitz", address(creation.blitz));
        string memory configJson = _serializeConfig(config);
        string memory key = "blitzManifest";
        vm.serializeUint(key, "chainId", ARC_TESTNET);
        vm.serializeUint(key, "startBlock", creation.startBlock);
        vm.serializeBytes32(key, "deploymentTx", creation.txHash);
        vm.serializeString(key, "addresses", addresses);
        return vm.serializeString(key, "config", configJson);
    }

    function _config(address signer, address guardian)
        private
        returns (KismetBlitz.DeploymentConfig memory config, address deployer)
    {
        if (signer == address(0) || signer == msg.sender || signer == guardian) revert InvalidSigner();
        if (guardian == address(0) || guardian.code.length != 0) revert InvalidGuardian();
        config.genesis = SafeCast.toUint64(Math.ceilDiv(block.timestamp, 60) * 60);
        config.period = 60;
        config.bettingBuffer = 2;
        config.settleMinDelay = 10;
        config.claimDelay = 120;
        config.timeout = 6 hours;
        config.assets[0] = "BTC";
        config.assets[1] = "ETH";
        config.assets[2] = "SOL";
        config.pricePrecision = 1e8;
        config.priceUpperBound = 1e18;
        config.initialSigner = signer;
        config.guardian = guardian;
        if (block.chainid == ARC_TESTNET) {
            string memory existing = _deploymentRecord();
            if (
                vm.parseJsonUint(existing, ".chainId") != ARC_TESTNET
                    || vm.parseJsonAddress(existing, ".config.collateral") != ARC_USDC
                    || !vm.keyExistsJson(existing, ".config.guardian")
                    || !vm.keyExistsJson(existing, ".config.safeOwners")
            ) revert InvalidExistingDeployment();
            config.usdc = IERC20(ARC_USDC);
            deployer = vm.parseJsonAddress(existing, ".config.deployer");
            config.admin = vm.parseJsonAddress(existing, ".config.highPriv");
            config.protocolTreasury = vm.parseJsonAddress(existing, ".config.treasury");
            config.integrator = vm.parseJsonAddress(existing, ".config.integrator");
            address hotWallet = vm.parseJsonAddress(existing, ".config.hotWallet");
            if (
                signer == deployer || signer == hotWallet || signer == config.admin || signer == config.protocolTreasury
                    || signer == config.integrator || signer == vm.parseJsonAddress(existing, ".config.badgeSigner")
            ) revert InvalidSigner();
            if (
                guardian != vm.parseJsonAddress(existing, ".config.guardian") || guardian == deployer
                    || guardian == hotWallet || guardian == config.admin
            ) revert InvalidGuardian();
            if (deployer == address(0)) revert InvalidExistingDeployment();
            _verifySafe(config.admin, vm.parseJsonAddressArray(existing, ".config.safeOwners"));
        } else {
            deployer = msg.sender;
            if (guardian == deployer) revert InvalidGuardian();
            config.admin = deployer;
            config.protocolTreasury = deployer;
            config.integrator = deployer;
        }
    }

    function _deploymentRecord() internal view virtual returns (string memory) {
        return vm.readFile(ARC_SOURCE);
    }

    function _verifySafe(address admin, address[] memory expected) private {
        if (admin.code.length == 0 || expected.length != 3 || !_isKnownSafeProxy(admin)) revert InvalidSafe();
        IBlitzSafe safe = IBlitzSafe(admin);
        if (
            SAFE_SINGLETON.code.length == 0 || safe.masterCopy() != SAFE_SINGLETON
                || keccak256(bytes(safe.VERSION())) != keccak256("1.4.1") || safe.getThreshold() != 2
        ) revert InvalidSafe();
        address[] memory owners = safe.getOwners();
        if (owners.length != expected.length) revert InvalidSafe();
        for (uint256 i; i < expected.length; ++i) {
            address owner = expected[i];
            if (owner == address(0) || owner == expected[(i + 1) % 3]) revert InvalidSafe();
            if (owner != owners[0] && owner != owners[1] && owner != owners[2]) revert InvalidSafe();
        }
    }

    function _isKnownSafeProxy(address admin) private returns (bool) {
        if (SAFE_PROXY_FACTORY.code.length == 0) return false;
        // 用已知工厂的创建代码在本地生成参考代理，避免信任任意合约返回的 masterCopy。
        bytes memory init = abi.encodePacked(
            IBlitzSafeProxyFactory(SAFE_PROXY_FACTORY).proxyCreationCode(), abi.encode(SAFE_SINGLETON)
        );
        address referenceProxy;
        assembly ("memory-safe") {
            referenceProxy := create(0, add(init, 0x20), mload(init))
        }
        return referenceProxy != address(0) && admin.codehash == referenceProxy.codehash;
    }

    function _readReceipt(string memory json) private view returns (Creation memory creation) {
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

        creation.txHash = vm.parseJsonBytes32(json, ".transactions[0].hash");
        address created = vm.parseJsonAddress(json, ".transactions[0].contractAddress");
        creation.startBlock = _quantity(json, ".receipts[0].blockNumber");
        creation.blockHash = vm.parseJsonBytes32(json, ".receipts[0].blockHash");
        if (
            creation.txHash == bytes32(0)
                || creation.txHash != vm.parseJsonBytes32(json, ".receipts[0].transactionHash")
                || created != vm.parseJsonAddress(json, ".receipts[0].contractAddress") || created.code.length == 0
                || creation.startBlock == 0 || creation.startBlock > block.number || creation.blockHash == bytes32(0)
        ) revert InvalidReceipt();
        creation.blitz = KismetBlitz(created);
    }

    function _quantity(string memory json, string memory key) private pure returns (uint256) {
        return vm.parseUint(vm.parseJsonString(json, key));
    }

    function _verifyRpcCreation(Creation memory creation, address deployer, KismetBlitz.DeploymentConfig memory config)
        private
    {
        string memory params = string.concat('["', vm.toString(creation.txHash), '"]');
        string memory txn = _rpc("eth_getTransactionByHash", params);
        address deployed = address(creation.blitz);
        if (
            vm.parseJsonBytes32(txn, ".hash") != creation.txHash
                || vm.parseJsonBytes32(txn, ".blockHash") != creation.blockHash
                || _quantity(txn, ".blockNumber") != creation.startBlock || _quantity(txn, ".value") != 0
                || vm.parseJsonAddress(txn, ".from") != deployer || !vm.keyExistsJson(txn, ".to")
                || keccak256(vm.parseJson(txn, ".to")) != keccak256(abi.encode(bytes32(0)))
                || vm.computeCreateAddress(deployer, _quantity(txn, ".nonce")) != deployed
        ) revert InvalidReceipt();
        bytes memory expectedInput = abi.encodePacked(type(KismetBlitz).creationCode, abi.encode(config));
        if (keccak256(vm.parseJsonBytes(txn, ".input")) != keccak256(expectedInput)) revert DeploymentMismatch();

        string memory receipt = _rpc("eth_getTransactionReceipt", params);
        if (
            vm.parseJsonBytes32(receipt, ".transactionHash") != creation.txHash
                || vm.parseJsonBytes32(receipt, ".blockHash") != creation.blockHash
                || _quantity(receipt, ".blockNumber") != creation.startBlock || _quantity(receipt, ".status") != 1
                || vm.parseJsonAddress(receipt, ".from") != deployer
                || vm.parseJsonAddress(receipt, ".contractAddress") != deployed
        ) revert InvalidReceipt();
    }

    function _rpc(string memory method, string memory params) internal virtual returns (string memory) {
        return string(vm.rpc(method, params));
    }

    function _verifyCreationLog(Creation memory creation, address signer) private view {
        bytes32[] memory topics = new bytes32[](4);
        topics[0] = KismetBlitz.SignerRotated.selector;
        topics[2] = bytes32(uint256(uint160(signer)));
        // 其余索引为构造事件的旧签名者零地址与生效轮 0。
        Vm.EthGetLogs[] memory logs = _creationLogs(creation.startBlock, address(creation.blitz), topics);
        if (
            logs.length != 1 || logs[0].removed || logs[0].transactionHash != creation.txHash
                || logs[0].emitter != address(creation.blitz) || logs[0].blockNumber != creation.startBlock
                || logs[0].blockHash != creation.blockHash || logs[0].data.length != 0
                || keccak256(abi.encode(logs[0].topics)) != keccak256(abi.encode(topics))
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

    function _verifyRuntime(KismetBlitz blitz, KismetBlitz.DeploymentConfig memory config) private {
        uint256 timestamp = vm.getBlockTimestamp();
        vm.warp(config.genesis);
        KismetBlitz referenceBlitz = new KismetBlitz(config);
        vm.warp(timestamp);
        bytes memory expected = address(referenceBlitz).code;
        bytes32[4] memory words = [
            bytes32(uint256(uint160(address(referenceBlitz)))),
            bytes32(uint256(uint160(address(blitz)))),
            _domain(address(referenceBlitz)),
            _domain(address(blitz))
        ];
        _patchDomainReferences(expected, words);
        if (address(blitz).codehash != keccak256(expected)) revert DeploymentMismatch();
    }

    function _patchDomainReferences(bytes memory expected, bytes32[4] memory words) private view {
        // 参考合约和实际合约只有 EIP-712 的地址及域缓存不同。
        string memory artifact = vm.readFile(BLITZ_ARTIFACT);
        ImmutableReference[] memory refs =
            abi.decode(vm.parseJson(artifact, ".deployedBytecode.immutableReferences.*[*]"), (ImmutableReference[]));
        for (uint256 i; i < refs.length; ++i) {
            ImmutableReference memory ref = refs[i];
            if (ref.length != 32 || ref.start > expected.length - 32) revert DeploymentMismatch();
            uint256 offset = ref.start;
            bytes32 word;
            assembly ("memory-safe") {
                word := mload(add(add(expected, 0x20), offset))
            }
            if (word == words[0]) word = words[1];
            else if (word == words[2]) word = words[3];
            else continue;
            assembly ("memory-safe") {
                mstore(add(add(expected, 0x20), offset), word)
            }
        }
    }

    function _domain(address verifier) private view returns (bytes32) {
        return keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("KismetBlitz"),
                keccak256("1"),
                block.chainid,
                verifier
            )
        );
    }

    function _verifyDeployment(KismetBlitz blitz, KismetBlitz.DeploymentConfig memory config) private view {
        KismetBlitz.Params memory params = blitz.currentParams();
        if (
            blitz.defaultAdmin() != config.admin || blitz.defaultAdminDelay() != 1 days
                || !blitz.hasRole(blitz.GUARDIAN_ROLE(), config.guardian) || params.signer != config.initialSigner
                || params.protocolBps != 100 || params.integratorBps != 60 || params.minBet != 1e6
                || params.maxUserBet != 50e6 || params.maxRoundPool != 1000e6 || params.maxOutcomePool != 500e6
        ) revert DeploymentMismatch();
    }

    function _serializeConfig(KismetBlitz.DeploymentConfig memory config) private pure returns (string memory) {
        string memory configType = "DeploymentConfig(address usdc,uint64 genesis,uint64 period,uint64 bettingBuffer,"
            "uint64 settleMinDelay,uint64 claimDelay,uint64 timeout,bytes32[3] assets,uint256 pricePrecision,uint256 priceUpperBound,"
            "address initialSigner,address protocolTreasury,address integrator,address admin,address guardian)";
        return vm.serializeJsonType(configType, abi.encode(config));
    }
}
