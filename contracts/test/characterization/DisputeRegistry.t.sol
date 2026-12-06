// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {FTMarketV2} from "@ft/src/FTMarketV2.sol";
import {FTDisputeRegistry} from "@ft/src/adaptors/FTDisputeRegistry.sol";
import {Errors} from "@ft/lib/Errors.sol";
import {HasFTEvents} from "@ft/lib/Event.sol";
import {V2Fixture} from "../utils/V2Fixture.sol";

contract DisputeRegistryCharacterizationTest is V2Fixture {
    FTMarketV2 private market;
    bytes32 private question;
    uint256 private end;

    function setUp() public override {
        super.setUp();
        market = _openMarket(usdc, "V2 dispute baseline", DEFAULT_SEED);
        question = market.questionId();
        end = controller.getOutcomeEnd(question);
        vm.warp(end);
    }

    function test_Dispute_RecordsResolvedQuestionAndDoesNotBlockFinalisation() public {
        _resolve(market, YES);
        vm.expectEmit(true, true, false, true, address(disputes));
        emit HasFTEvents.DisputeAncillaryDataUpdated(question, alice, NO, bytes("evidence"));
        _post(question, alice, "evidence", NO);
        _assertUpdate(disputes.getLatestDisputeAncillaryUpdate(question, alice), end, NO, "evidence");

        // 登记条件由题目的状态决定。判定后超过 24 小时，只要未终裁仍可登记。
        vm.warp(end + 1 days + 1);
        _post(question, bob, "later evidence", NO);
        _assertUpdate(disputes.getLatestDisputeAncillaryUpdate(question, bob), end + 1 days + 1, NO, "later evidence");
        assertEq(controller.getOutcomeAnswer(question), YES);
        assertFalse(controller.isFinalised(question));

        _finalise(market, YES);
        assertTrue(controller.isFinalised(question));
        _assertUpdate(disputes.getLatestDisputeAncillaryUpdate(question, alice), end, NO, "evidence");
    }

    function test_Dispute_RejectsUnresolvedQuestion() public {
        vm.expectRevert(Errors.DRegistryQuestionNotResolved.selector);
        _post(question, alice, "unresolved", NO);
    }

    function test_Dispute_RejectsFinalisedQuestion() public {
        _resolve(market, YES);
        _finalise(market, YES);

        vm.expectRevert(Errors.DRegistryQuestionAlreadyFinalised.selector);
        _post(question, alice, "finalised", NO);
    }

    function test_Dispute_QueriesByQuestionAndOwnerWithPagination() public {
        FTMarketV2 otherMarket = _openMarket(usdc, "Other V2 dispute", DEFAULT_SEED);
        bytes32 otherQuestion = otherMarket.questionId();
        uint256 postedAt = controller.getOutcomeEnd(otherQuestion);
        vm.warp(postedAt);
        _resolve(market, YES);
        _resolve(otherMarket, YES);

        _post(question, alice, "first", NO);
        _post(question, bob, "other owner", NO);
        _post(otherQuestion, alice, "other question", NO);
        vm.warp(postedAt + 1);
        _post(question, alice, "second", NO);
        vm.warp(postedAt + 2);
        _post(question, alice, "third", YES | NO);

        FTDisputeRegistry.DisputeAncillaryDataUpdate[] memory all = disputes.getDisputeAncillaryUpdates(question, alice);
        assertEq(all.length, 3);
        _assertUpdate(all[0], postedAt, NO, "first");
        _assertUpdate(all[1], postedAt + 1, NO, "second");
        _assertUpdate(all[2], postedAt + 2, YES | NO, "third");
        _assertUpdate(disputes.getLatestDisputeAncillaryUpdate(question, alice), postedAt + 2, YES | NO, "third");
        _assertUpdate(disputes.getLatestDisputeAncillaryUpdate(question, bob), postedAt, NO, "other owner");
        _assertUpdate(disputes.getLatestDisputeAncillaryUpdate(otherQuestion, alice), postedAt, NO, "other question");
        assertEq(disputes.getDisputeAncillaryUpdates(question, bob).length, 1);
        assertEq(disputes.getDisputeAncillaryUpdates(otherQuestion, alice).length, 1);
        assertEq(disputes.getDisputeAncillaryUpdates(otherQuestion, bob).length, 0);

        FTDisputeRegistry.DisputeAncillaryDataUpdate[] memory page =
            disputes.getDisputeAncillaryUpdatesPaginated(question, alice, 1, 1);
        assertEq(page.length, 1);
        _assertUpdate(page[0], postedAt + 1, NO, "second");

        page = disputes.getDisputeAncillaryUpdatesPaginated(question, alice, 1, 10);
        assertEq(page.length, 2);
        _assertUpdate(page[0], postedAt + 1, NO, "second");
        _assertUpdate(page[1], postedAt + 2, YES | NO, "third");
        assertEq(disputes.getDisputeAncillaryUpdatesPaginated(question, alice, 3, 1).length, 0);

        vm.expectRevert(Errors.DRegistryLimitIsZero.selector);
        disputes.getDisputeAncillaryUpdatesPaginated(question, alice, 0, 0);
    }

    function _post(bytes32 questionId, address holder, bytes memory data, uint256 answer) private {
        vm.prank(holder);
        disputes.postDispute(questionId, data, answer);
    }

    function _assertUpdate(
        FTDisputeRegistry.DisputeAncillaryDataUpdate memory update,
        uint256 timestamp,
        uint256 answer,
        bytes memory data
    ) private pure {
        assertEq(update.timestamp, timestamp);
        assertEq(update.answerProposed, answer);
        assertEq(update.data, data);
    }
}
