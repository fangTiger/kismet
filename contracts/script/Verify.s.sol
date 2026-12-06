// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {console2} from "forge-std/Script.sol";
import {Deployment, IDeploymentController} from "./Deployment.s.sol";

contract Verify is Deployment {
    function run() external view {
        Manifest memory manifest = _read("");
        require(manifest.blockNumber > 0 && manifest.blockNumber <= block.number, "Invalid deployment block");
        _verify(manifest);
        if (
            IDeploymentController(manifest.addresses.controller).defaultAdmin() == manifest.config.highPriv
                && IDeploymentController(manifest.addresses.router).defaultAdmin() == manifest.config.highPriv
                && IDeploymentController(manifest.addresses.adaptor).defaultAdmin() == manifest.config.highPriv
                && IDeploymentController(manifest.addresses.badge).defaultAdmin() == manifest.config.highPriv
        ) {
            console2.log(unicode"链上核对通过，四项 DEFAULT_ADMIN 移交均已完成");
        } else {
            console2.log(unicode"链上配置核对通过，DEFAULT_ADMIN 移交待多签接受");
        }
    }
}
