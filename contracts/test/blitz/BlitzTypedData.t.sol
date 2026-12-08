// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {BlitzFixture} from "./BlitzFixture.sol";
import {KismetBlitz} from "../../src/kismet/blitz/KismetBlitz.sol";

contract BlitzTypedDataTest is BlitzFixture {
    function test_DigestsMatchViemFixedVectors() public {
        address verifier = 0x5615dEB798BB3E4dFa0139dFa1b3D433Cc23b72f;
        vm.chainId(31337);
        if (address(blitz) != verifier) vm.etch(verifier, address(blitz).code);
        KismetBlitz target = KismetBlitz(verifier);
        bytes32 evidence = 0x1111111111111111111111111111111111111111111111111111111111111111;

        // 固定向量由 viem 计算，并由 SDK 夹具独立复验。
        assertEq(
            target.snapshotDigest(KismetBlitz.Snapshot(1260, [uint256(100), 200, 300], evidence)),
            0xd53c24200ec5a13eff504ef08b099a19949d7d981ba9d5d1abc632395c93e640
        );
        assertEq(
            target.voidSnapshotDigest(KismetBlitz.VoidSnapshot(1260, evidence)),
            0x4b5a5ab2b7dd0062d833b78b474129068605fa66aca717c76e6d2be0342cc90e
        );
    }
}
