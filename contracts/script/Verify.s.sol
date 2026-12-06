// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {console2} from "forge-std/Script.sol";
import {Vm} from "forge-std/Vm.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {KismetAdaptor} from "../src/kismet/KismetAdaptor.sol";
import {Deployment} from "./Deployment.s.sol";

contract Verify is Deployment {
    bytes32 internal constant ROLE_GRANTED = keccak256("RoleGranted(bytes32,address,address)");
    uint256 private constant DEFAULT_LOG_BLOCK_SPAN = 10_000;

    function run() external view {
        _run(true);
    }

    function intermediate() external view {
        _run(false);
    }

    function _run(bool strict) private view {
        Manifest memory manifest = _read("");
        require(
            manifest.startBlock > 0 && manifest.startBlock <= manifest.blockNumber
                && manifest.blockNumber <= block.number,
            "Invalid deployment block"
        );
        _verify(manifest, strict, false);
        if (strict) {
            _verifyRoleGrants(manifest);
            console2.log(
                unicode"严格核对通过，四项 DEFAULT_ADMIN 移交均已完成，当前角色持有者均符合名单"
            );
        } else {
            console2.log(unicode"中间核对通过，各合约的 DEFAULT_ADMIN 状态见上方日志");
        }
    }

    function _verifyRoleGrants(Manifest memory manifest) private view {
        uint256 span = _logBlockSpan();
        require(span > 0, "VERIFY_LOG_BLOCK_SPAN must be positive");

        // AccessControl 不支持枚举，从部署起点查找授予记录，再用链上当前状态确认持有者。
        Addresses memory a = manifest.addresses;
        address[4] memory targets = [a.controller, a.router, a.adaptor, a.badge];
        for (uint256 i; i < targets.length; ++i) {
            _verifyTargetGrants(manifest, targets[i], span);
        }
    }

    function _logBlockSpan() internal view virtual returns (uint256) {
        return vm.envOr("VERIFY_LOG_BLOCK_SPAN", DEFAULT_LOG_BLOCK_SPAN);
    }

    function _verifyTargetGrants(Manifest memory manifest, address target, uint256 span) private view {
        uint256 first = manifest.startBlock;
        uint256 head = block.number;
        while (true) {
            uint256 last = head - first < span ? head : first + (span - 1);
            Vm.EthGetLogs[] memory grants = _roleGrantLogs(target, first, last);
            for (uint256 i; i < grants.length; ++i) {
                bytes32 role = grants[i].topics[1];
                address account = address(uint160(uint256(grants[i].topics[2])));
                if (
                    IAccessControl(target).hasRole(role, account) && !_isExpectedHolder(manifest, target, role, account)
                ) {
                    _revertUnexpectedRole(target, role, account);
                }
            }
            if (last == head) break;
            first = last + 1;
        }
    }

    function _isExpectedHolder(Manifest memory manifest, address target, bytes32 role, address account)
        private
        view
        returns (bool)
    {
        if (role == ADMIN) return account == manifest.config.highPriv;
        if (target == manifest.addresses.controller && (role == OPERATOR || role == GUARDIAN || role == UNPAUSER)) {
            return account == manifest.config.highPriv;
        }
        if (target == manifest.addresses.adaptor) {
            KismetAdaptor adaptor = KismetAdaptor(target);
            if (role == adaptor.CREATOR_ROLE() || role == adaptor.RESOLVER_ROLE()) {
                return account == manifest.config.hotWallet;
            }
            if (role == adaptor.FINALISER_ROLE()) return account == manifest.config.highPriv;
        }
        return false;
    }

    function _roleGrantLogs(address target, uint256 first, uint256 last)
        internal
        view
        virtual
        returns (Vm.EthGetLogs[] memory)
    {
        bytes32[] memory topics = new bytes32[](1);
        topics[0] = ROLE_GRANTED;
        return vm.eth_getLogs(first, last, target, topics);
    }
}
