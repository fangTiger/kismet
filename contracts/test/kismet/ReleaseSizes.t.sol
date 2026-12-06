// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {FTLensV2} from "@ft/src/lens/FTLensV2.sol";
import {V2Fixture} from "../utils/V2Fixture.sol";

contract ReleaseSizesTest is V2Fixture {
    function test_ControllerLeavesTwoKiBForRescue() external view {
        address implementation = address(
            uint160(
                uint256(
                    vm.load(address(controller), 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc)
                )
            )
        );
        assertLe(implementation.code.length, 24_576 - 2_048);
    }
}

contract LensSizeTest is Test {
    function test_LensLeavesOneKiB() external {
        FTLensV2 lens = new FTLensV2();
        assertLe(address(lens).code.length, 24_576 - 1_024);
    }
}
