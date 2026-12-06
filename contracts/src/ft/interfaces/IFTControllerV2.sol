// SPDX-License-Identifier: GPL-3.0-or-later
// Modified by Kismet: 声明 Adaptor 与 Router 注册接口及事件。
pragma solidity ^0.8.29;

import {QuestionParams, MarketParams} from "@ft/src/controllerv2/ControllerStorage.sol";

import {IRegistry} from "@ft/src/interfaces/IRegistry.sol";

interface IFTControllerV2 is IRegistry {
    event AdaptorSet(address indexed adaptor);
    event RouterSet(address indexed previousRouter, address indexed newRouter);

    function setAdaptor(address adaptor_) external;
    function setRouter(address router_) external;
    function adaptor() external view returns (address);
    function router() external view returns (address);

    /**
     * @notice assumes 1 OT seed amount for all outcomes
     */
    function deployMarket(
        QuestionParams calldata paramsQuestion,
        MarketParams calldata paramsMarket,
        address oracle,
        uint256 otSeed
    ) external returns (bytes32 questionId, address market);

    function seedLiquidity(address market, uint256[] calldata tokenIds, uint256[] calldata otAmounts) external;
    function postUpdate(bytes32 questionId, bytes calldata update) external;

    function addOutcomes(bytes32 questionId, string[] calldata names, string[] calldata imageUris) external;
    function modifyTimestampEnd(bytes32 questionId, uint128 timestampEndNew) external;
    function setImageUri(bytes32 questionId, string calldata imageUri) external;
    function setOutcomeImageUri(bytes32 questionId, uint256 indexOutcome, string calldata imageUri) external;

    function resolveOutcome(bytes32 questionId, uint256 answer) external;
    function unresolveOutcome(bytes32 questionId) external;
    function finaliseOutcome(bytes32 questionId, uint256 answerChallenge) external;

    function predictMarketAddress(
        address collateral,
        uint256 parentTokenId,
        bytes32 questionId,
        address curve,
        uint128 timestampStart
    ) external view returns (address);

    function isMarket(address market) external view returns (bool);
    function getFeeRate(address market) external view returns (uint80);
    function getDefaultFeeRate() external view returns (uint80);
}
