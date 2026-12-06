// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";

contract ArcTransientStorageProbe is ReentrancyGuardTransient {
    function checkTransientStorage() external nonReentrant {
        // 在修饰器退出并清除锁之前，读取本次调用写入的瞬态锁。
        assert(_reentrancyGuardEntered());
    }
}
