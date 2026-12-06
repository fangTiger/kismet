// SPDX-License-Identifier: GPL-3.0-or-later
// Modified by Kismet: 仅通过 V2 Controller 验证题目与争议登记状态。
pragma solidity ^0.8.29;

import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";

import {IRegistry} from "@ft/src/interfaces/IRegistry.sol";
import {Errors} from "@ft/lib/Errors.sol";
import {HasFTEvents} from "@ft/lib/Event.sol";

contract FTDisputeRegistry is ReentrancyGuardTransient, HasFTEvents {
    uint256 private constant MAX_DISPUTE_DATA_LENGTH = 30000;

    IRegistry public immutable controllerV2;

    struct DisputeAncillaryDataUpdate {
        uint256 timestamp;
        uint256 answerProposed;
        bytes data;
    }

    mapping(bytes32 id => DisputeAncillaryDataUpdate[] updatesPerId) private updates; // keccak256(abi.encode(controller, questionId, owner))

    constructor(address _controllerV2) {
        require(_controllerV2 != address(0), "controllerV2 zero");
        controllerV2 = IRegistry(_controllerV2);
    }

    function postDispute(bytes32 questionId, bytes calldata update, uint256 answerProposed) external nonReentrant {
        require(update.length <= MAX_DISPUTE_DATA_LENGTH, Errors.RegistryExceedMaxAncillaryDataUpdateLength());

        require(_hasQuestion(questionId), Errors.DRegistryInvalidQuestion());
        require(controllerV2.getOutcomeAnswer(questionId) != 0, Errors.DRegistryQuestionNotResolved());
        require(!controllerV2.isFinalised(questionId), Errors.DRegistryQuestionAlreadyFinalised());

        bytes32 id = _getDisputeId(questionId, msg.sender);
        updates[id].push(
            DisputeAncillaryDataUpdate({timestamp: block.timestamp, answerProposed: answerProposed, data: update})
        );
        emit DisputeAncillaryDataUpdated(questionId, msg.sender, answerProposed, update);
    }

    function getLatestDisputeAncillaryUpdate(bytes32 questionId, address owner)
        external
        view
        returns (DisputeAncillaryDataUpdate memory)
    {
        if (!_hasQuestion(questionId)) return DisputeAncillaryDataUpdate({timestamp: 0, answerProposed: 0, data: ""});

        bytes32 id = _getDisputeId(questionId, owner);
        DisputeAncillaryDataUpdate[] storage updatesOwner = updates[id];
        if (updatesOwner.length == 0) return DisputeAncillaryDataUpdate({timestamp: 0, answerProposed: 0, data: ""});

        return updatesOwner[updatesOwner.length - 1];
    }

    function getDisputeAncillaryUpdates(bytes32 questionId, address owner)
        external
        view
        returns (DisputeAncillaryDataUpdate[] memory)
    {
        if (!_hasQuestion(questionId)) return new DisputeAncillaryDataUpdate[](0);

        bytes32 id = _getDisputeId(questionId, owner);
        return updates[id];
    }

    function getDisputeAncillaryUpdatesPaginated(bytes32 questionId, address owner, uint256 offset, uint256 limit)
        external
        view
        returns (DisputeAncillaryDataUpdate[] memory page)
    {
        require(limit > 0, Errors.DRegistryLimitIsZero());

        if (!_hasQuestion(questionId)) return new DisputeAncillaryDataUpdate[](0);

        bytes32 id = _getDisputeId(questionId, owner);
        DisputeAncillaryDataUpdate[] storage updatesOwner = updates[id];
        uint256 total = updatesOwner.length;
        if (offset >= total) return new DisputeAncillaryDataUpdate[](0);

        uint256 from = offset;
        uint256 to = from + limit;
        if (to > total) to = total;
        uint256 len = to - from;

        page = new DisputeAncillaryDataUpdate[](len);
        for (uint256 i = 0; i < len; ++i) {
            page[i] = updatesOwner[from + i];
        }
    }

    function _hasQuestion(bytes32 questionId) internal view returns (bool) {
        return controllerV2.getNumOutcomes(questionId) > 0;
    }

    function _getDisputeId(bytes32 questionId, address owner) internal view returns (bytes32) {
        return keccak256(abi.encode(address(controllerV2), questionId, owner));
    }
}
