// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {Script, console2} from "forge-std/Script.sol";
import {PowerCurve} from "@ft/src/curves/PowerCurve.sol";

/// @dev 为真实 PowerCurve 提供最小市场与 Registry 读接口。
contract SdkPowerMarket {
    uint128 public immutable timestampStart;
    uint128 public immutable timestampEnd;
    uint80 public immutable feeRate;
    uint8 public constant collateralDecimals = 6;

    constructor(uint80 protocolFeeRate) {
        timestampStart = uint128(block.timestamp + 1 hours);
        timestampEnd = timestampStart + 10 days;
        feeRate = protocolFeeRate;
    }

    function registry() external view returns (address) {
        return address(this);
    }

    function totalSupply(uint256 tokenId) external pure returns (uint256) {
        // 夹具以 tokenId 编码任意供应量，差分用例可并行读取且无需写链。
        return tokenId;
    }

    function getConfig(address) external view returns (address, uint80, uint256, uint128, uint256, bool) {
        return (address(0), feeRate, 2, timestampEnd, 0, false);
    }
}

contract SdkPowerCurve is Script {
    function run(uint256[8] calldata params, uint80 feeRate) external {
        vm.startBroadcast();
        PowerCurve curve =
            new PowerCurve(params[0], params[1], params[2], params[3], params[4], params[5], params[6], params[7]);
        SdkPowerMarket market = new SdkPowerMarket(feeRate);
        vm.stopBroadcast();

        console2.log("SDK_POWER_CURVE", address(curve));
        console2.log("SDK_POWER_MARKET", address(market));
    }
}
