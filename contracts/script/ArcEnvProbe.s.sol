// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {Script} from "forge-std/Script.sol";
import {console2} from "forge-std/console2.sol";
import {ArcTransientStorageProbe} from "../src/probe/ArcTransientStorageProbe.sol";

contract ArcEnvProbe is Script {
    uint256 private constant ARC_TESTNET_CHAIN_ID = 5_042_002;
    IERC20Metadata private constant USDC = IERC20Metadata(0x3600000000000000000000000000000000000000);
    uint256 private constant TRANSFER_AMOUNT = 10_000; // 0.01 USDC，按 6 位小数计。

    function run(address recipient) external {
        require(block.chainid == ARC_TESTNET_CHAIN_ID, unicode"请连接 Arc 测试网");
        uint256 privateKey = vm.envUint("PRIVATE_KEY");
        require(
            recipient != address(0) && recipient != vm.addr(privateKey), unicode"请指定另一个非零收款地址"
        );
        require(USDC.decimals() == 6, unicode"USDC 小数位数不符");

        uint256 balanceBefore = USDC.balanceOf(recipient);

        // 广播时用 --with-gas-price 指定至少 20 gwei 的 maxFeePerGas。
        vm.startBroadcast(privateKey);
        ArcTransientStorageProbe probe = new ArcTransientStorageProbe();
        probe.checkTransientStorage();
        require(USDC.transfer(recipient, TRANSFER_AMOUNT), unicode"USDC 转账失败");
        vm.stopBroadcast();

        uint256 balanceAfter = USDC.balanceOf(recipient);
        require(balanceAfter == balanceBefore + TRANSFER_AMOUNT, unicode"收款余额增量不符");
        console2.log(unicode"USDC 收款余额（最小单位），转账前", balanceBefore);
        console2.log(unicode"USDC 收款余额（最小单位），转账后", balanceAfter);
    }
}
