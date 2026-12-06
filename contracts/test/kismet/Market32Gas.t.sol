// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {FTMarketV2} from "@ft/src/FTMarketV2.sol";
import {MarketParams, QuestionParams} from "@ft/src/controllerv2/ControllerStorage.sol";
import {Market} from "@ft/lib/Market.sol";
import {KismetFixture} from "../utils/KismetFixture.sol";

contract Market32GasTest is KismetFixture {
    uint256 private constant OUTCOME_COUNT = 32;
    uint256 private constant SEED_OT = 10_000 ether;
    uint256 private constant ALL_WIN = type(uint32).max;
    FTMarketV2 private settled;

    function setUp() public override {
        super.setUp();
        (QuestionParams memory question, MarketParams memory params) = _params32("32-outcome timeout");
        vm.prank(creator);
        (bytes32 questionId, address market) = adaptor.createMarket(question, params, SEED_OT);
        vm.warp(uint256(question.timestampEnd) + TIMEOUT_PERIOD);
        vm.prank(alice);
        adaptor.settleTimeout(questionId);
        assertEq(controller.getOutcomeAnswer(questionId), ALL_WIN);
        assertTrue(controller.isFinalised(questionId));
        settled = FTMarketV2(market);
    }

    function test_Gas_Open32OutcomesThroughAdaptor() public {
        (QuestionParams memory question, MarketParams memory params) = _params32("32-outcome gas");
        vm.prank(creator);
        uint256 gasBefore = gasleft();
        (bytes32 questionId, address market) = adaptor.createMarket(question, params, SEED_OT);
        uint256 used = gasBefore - gasleft();

        assertEq(controller.getNumOutcomes(questionId), OUTCOME_COUNT);
        assertGt(FTMarketV2(market).totalMarketCap(), 0);
        emit log_named_uint("32-outcome Adaptor.createMarket", used);
    }

    function test_Gas_Claim32AllWinningOutcomesAfterTimeout() public {
        uint256[] memory ids = new uint256[](OUTCOME_COUNT);
        uint256[] memory amounts = new uint256[](OUTCOME_COUNT);
        for (uint256 i; i < OUTCOME_COUNT; ++i) {
            ids[i] = Market.toTokenId(i);
            amounts[i] = SEED_OT;
        }
        uint256 collateralBefore = usdc.balanceOf(treasury);
        uint256 pool = settled.totalMarketCap();
        assertGt(pool, 0);
        vm.prank(treasury);
        uint256 gasBefore = gasleft();
        uint256 payout = settled.claim(treasury, ids, amounts);
        uint256 used = gasBefore - gasleft();

        assertEq(payout, pool);
        assertEq(usdc.balanceOf(treasury) - collateralBefore, pool);
        assertEq(settled.totalMarketCap(), 0);
        assertEq(usdc.balanceOf(address(settled)), 0);
        emit log_named_uint("32-outcome all-winning Market.claim", used);
    }

    function _params32(string memory title)
        private
        view
        returns (QuestionParams memory question, MarketParams memory params)
    {
        (question, params) = _marketParams(address(usdc), title);
        question.outcomeNames = new string[](OUTCOME_COUNT);
        question.outcomeImageUris = new string[](OUTCOME_COUNT);
        for (uint256 i; i < OUTCOME_COUNT; ++i) {
            question.outcomeNames[i] = string.concat("Outcome ", vm.toString(i + 1));
        }
    }
}
