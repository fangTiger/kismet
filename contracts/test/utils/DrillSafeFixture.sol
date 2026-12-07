// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

/// @dev 仅用于 Anvil。使用 Safe v1.4.1 的 EIP-712 哈希和 ECDSA 排序规则。
contract DrillSafeFixture {
    bytes32 private constant DOMAIN_TYPEHASH = keccak256("EIP712Domain(uint256 chainId,address verifyingContract)");
    bytes32 private constant SAFE_TX_TYPEHASH = keccak256(
        "SafeTx(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,address gasToken,address refundReceiver,uint256 nonce)"
    );

    uint256 public nonce;
    mapping(address => bool) public isOwner;

    event ExecutionSuccess(bytes32 txHash, uint256 payment);
    event ExecutionFailure(bytes32 txHash, uint256 payment);

    constructor(address[3] memory owners) {
        for (uint256 i; i < owners.length; ++i) {
            require(owners[i] != address(0) && !isOwner[owners[i]]);
            isOwner[owners[i]] = true;
        }
    }

    function getThreshold() external pure returns (uint256) {
        return 2;
    }

    // 本地 Anvil 使用 Arc chain id 时，部署脚本会核对代理 singleton 地址。
    function masterCopy() external pure returns (address) {
        return 0x41675C099F32341bf84BFc5382aF534df5C7461a;
    }

    function getTransactionHash(
        address to,
        uint256 value,
        bytes calldata data,
        uint8 operation,
        uint256 safeTxGas,
        uint256 baseGas,
        uint256 gasPrice,
        address gasToken,
        address refundReceiver,
        uint256 txNonce
    ) public view returns (bytes32) {
        bytes32 domain = keccak256(abi.encode(DOMAIN_TYPEHASH, block.chainid, address(this)));
        bytes32 payload = keccak256(
            abi.encode(
                SAFE_TX_TYPEHASH,
                to,
                value,
                keccak256(data),
                operation,
                safeTxGas,
                baseGas,
                gasPrice,
                gasToken,
                refundReceiver,
                txNonce
            )
        );
        return keccak256(abi.encodePacked(hex"1901", domain, payload));
    }

    function execTransaction(
        address to,
        uint256 value,
        bytes calldata data,
        uint8 operation,
        uint256 safeTxGas,
        uint256 baseGas,
        uint256 gasPrice,
        address gasToken,
        address payable refundReceiver,
        bytes calldata signatures
    ) external payable returns (bool success) {
        require(operation <= 1 && safeTxGas == 0 && baseGas == 0 && gasPrice == 0);
        require(gasToken == address(0) && refundReceiver == address(0));
        bytes32 txHash = getTransactionHash(to, value, data, operation, 0, 0, 0, address(0), address(0), nonce++);
        require(signatures.length == 130);
        address first = _recover(txHash, signatures[:65]);
        address second = _recover(txHash, signatures[65:]);
        require(first < second && isOwner[first] && isOwner[second]);
        if (operation == 0) {
            (success,) = to.call{value: value}(data);
        } else {
            (success,) = to.delegatecall(data);
            // 批次沿用 Safe 零费用模式的失败语义，估算必须覆盖成功的内部执行。
            require(success);
        }
        // 让集成测试覆盖外层成功、内层失败的回执分支。
        if (success) emit ExecutionSuccess(txHash, 0);
        else emit ExecutionFailure(txHash, 0);
    }

    function _recover(bytes32 txHash, bytes calldata signature) private pure returns (address) {
        uint8 v = uint8(signature[64]);
        require(v == 27 || v == 28);
        return ecrecover(txHash, v, bytes32(signature[:32]), bytes32(signature[32:64]));
    }
}

/// @dev Anvil 夹具，按 MultiSendCallOnly v1.4.1 的打包格式原子执行 CALL。
contract MultiSendCallOnlyFixture {
    function multiSend(bytes calldata transactions) external payable {
        uint256 cursor;
        while (cursor < transactions.length) {
            require(transactions.length - cursor >= 85 && transactions[cursor] == 0);
            address target;
            uint256 value;
            uint256 length;
            assembly ("memory-safe") {
                let position := add(transactions.offset, cursor)
                target := shr(96, calldataload(add(position, 1)))
                value := calldataload(add(position, 21))
                length := calldataload(add(position, 53))
            }
            uint256 start = cursor + 85;
            require(length <= transactions.length - start);
            cursor = start + length;
            (bool success,) = target.call{value: value}(transactions[start:cursor]);
            require(success);
        }
    }
}
