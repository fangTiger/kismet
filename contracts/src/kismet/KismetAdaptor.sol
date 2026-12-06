// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {
    AccessControlDefaultAdminRules
} from "@openzeppelin/contracts/access/extensions/AccessControlDefaultAdminRules.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {IFTControllerV2} from "@ft/src/interfaces/IFTControllerV2.sol";
import {MarketParams, QuestionParams} from "@ft/src/controllerv2/ControllerStorage.sol";
import {IFTCurve} from "@ft/src/interfaces/IFTCurve.sol";
import {Errors} from "@ft/lib/Errors.sol";
import {FTMath} from "@ft/lib/FTMath.sol";
import {Market} from "@ft/lib/Market.sol";
import {QuestionV2} from "@ft/lib/QuestionV2.sol";

contract KismetAdaptor is AccessControlDefaultAdminRules, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    bytes32 public constant CREATOR_ROLE = keccak256("CREATOR_ROLE");
    bytes32 public constant RESOLVER_ROLE = keccak256("RESOLVER_ROLE");
    bytes32 public constant FINALISER_ROLE = keccak256("FINALISER_ROLE");

    IFTControllerV2 public immutable controller;
    uint256 public immutable DISPUTE_WINDOW;
    uint256 public constant TIMEOUT_PERIOD = 7 days;
    uint256 private constant MAX_CORRECTIONS = 3;

    mapping(bytes32 => uint256) public resolvedAt;
    mapping(bytes32 => uint256) public correctionCount;
    mapping(bytes32 => bool) public titleUsed;
    mapping(bytes32 => uint256) public lastUnresolvedAt;

    error InvalidOutcomeCount();
    error TitleAlreadyUsed();
    error DeadlineNotReached();
    error CorrectionLimitReached();
    error UnresolveCorrectionLimitReached();
    error DisputeWindowOpen();
    error TimeoutNotReached();
    error AlreadyResolved();
    error InvalidController();
    error InvalidDisputeWindow();

    event Resolved(bytes32 indexed questionId, uint256 answer, string evidenceUri);
    event EmergencyResolved(bytes32 indexed questionId, uint256 answer, string evidenceUri);
    event TimeoutSettled(bytes32 indexed questionId, uint256 answer);

    constructor(address controller_, address admin, uint256 disputeWindow)
        AccessControlDefaultAdminRules(1 days, admin)
    {
        if (controller_.code.length == 0) revert InvalidController();
        if (disputeWindow == 0) revert InvalidDisputeWindow();
        controller = IFTControllerV2(controller_);
        DISPUTE_WINDOW = disputeWindow;
    }

    /// @notice 从开市者收取种子款，由 Controller 原子完成部署与下种。
    function createMarket(QuestionParams calldata question, MarketParams calldata params, uint256 otSeed)
        external
        onlyRole(CREATOR_ROLE)
        nonReentrant
        returns (bytes32 questionId, address market)
    {
        uint256 count = question.outcomeNames.length;
        if (count < 2 || count > 32) revert InvalidOutcomeCount();
        if (params.parentTokenId != 0) revert Errors.FactoryNestedCollateralNotAllowed();
        if (params.collateral == address(0)) revert Errors.FactoryNativeTokenNotAllowed();
        if (otSeed == 0) revert Errors.FactoryInvalidSeedAmount();

        bytes32 titleHash = keccak256(bytes(question.title));
        if (titleUsed[titleHash]) revert TitleAlreadyUsed();
        titleUsed[titleHash] = true;

        IERC20 collateral = IERC20(params.collateral);
        uint256 seedCost = _quoteSeedCost(question, params, count, otSeed);
        collateral.safeTransferFrom(msg.sender, address(this), seedCost);
        collateral.forceApprove(address(controller), seedCost);
        (questionId, market) = controller.deployMarket(question, params, address(this), otSeed);

        // 曲线报价须与工厂实际扣款一致，确保本次种子款与授权全部用完。
        if (collateral.allowance(address(this), address(controller)) != 0) revert Errors.FactorySeedCostMismatch();
    }

    /// @notice 提交单一获胜结果及依据，每次成功判定都重新开始争议窗口。
    function resolve(bytes32 questionId, uint256 answer, string calldata evidenceUri) external onlyRole(RESOLVER_ROLE) {
        _validateResolution(questionId, answer);

        if (resolvedAt[questionId] != 0) {
            uint256 count = correctionCount[questionId];
            if (count >= MAX_CORRECTIONS) revert CorrectionLimitReached();
            correctionCount[questionId] = count + 1;
        }
        _recordResolution(questionId, answer);
        emit Resolved(questionId, answer, evidenceUri);
    }

    /// @notice 终裁者应急改判，重新开始争议窗口并保留普通改判次数。
    function emergencyResolve(bytes32 questionId, uint256 answer, string calldata evidenceUri)
        external
        onlyRole(FINALISER_ROLE)
    {
        _validateResolution(questionId, answer);
        _recordResolution(questionId, answer);
        emit EmergencyResolved(questionId, answer, evidenceUri);
    }

    /// @notice 撤销当前判定，保留上次判定时间以识别后续改判。
    function unresolve(bytes32 questionId) external onlyRole(RESOLVER_ROLE) {
        if (correctionCount[questionId] >= MAX_CORRECTIONS) revert UnresolveCorrectionLimitReached();
        controller.unresolveOutcome(questionId);
        lastUnresolvedAt[questionId] = block.timestamp;
    }

    /// @notice 争议窗口结束后，按 Controller 当前记录的答案终裁。
    function finalise(bytes32 questionId) external onlyRole(FINALISER_ROLE) {
        uint256 answer = controller.getOutcomeAnswer(questionId);
        if (answer == 0) revert Errors.RegistryNotResolved();
        if (block.timestamp - resolvedAt[questionId] < DISPUTE_WINDOW) revert DisputeWindowOpen();
        controller.finaliseOutcome(questionId, answer);
    }

    /// @notice 截止满七天、撤销后的争议窗口已过且当前未判定时，将全部结果原子判定为获胜并终裁。
    function settleTimeout(bytes32 questionId) external {
        uint256 end = controller.getOutcomeEnd(questionId);
        if (block.timestamp < end + TIMEOUT_PERIOD) revert TimeoutNotReached();
        if (controller.getOutcomeAnswer(questionId) != 0) revert AlreadyResolved();
        if (block.timestamp - lastUnresolvedAt[questionId] < DISPUTE_WINDOW) revert TimeoutNotReached();

        uint256 answer = (uint256(1) << controller.getNumOutcomes(questionId)) - 1;
        controller.resolveOutcome(questionId, answer);
        controller.finaliseOutcome(questionId, answer);
        resolvedAt[questionId] = block.timestamp;
        emit TimeoutSettled(questionId, answer);
    }

    function _validateResolution(bytes32 questionId, uint256 answer) private view {
        if (block.timestamp < controller.getOutcomeEnd(questionId)) revert DeadlineNotReached();
        uint256 outcomeLimit = uint256(1) << controller.getNumOutcomes(questionId);
        if (answer == 0 || answer >= outcomeLimit || (answer & (answer - 1)) != 0) {
            revert Errors.RegistryInvalidAnswer();
        }
    }

    function _recordResolution(bytes32 questionId, uint256 answer) private {
        controller.resolveOutcome(questionId, answer);
        resolvedAt[questionId] = block.timestamp;
    }

    function _quoteSeedCost(
        QuestionParams calldata question,
        MarketParams calldata params,
        uint256 count,
        uint256 otSeed
    ) private view returns (uint256 seedCost) {
        uint256[] memory tokenIds = new uint256[](count);
        uint256[] memory otAmounts = new uint256[](count);
        for (uint256 i; i < count; ++i) {
            tokenIds[i] = Market.toTokenId(i);
            otAmounts[i] = otSeed;
        }
        // 用工厂的开市时间和预计算地址读取实际费率，包括市场级费率覆盖。
        uint128 start = FTMath.max128(params.timestampStart, FTMath.toUint128(block.timestamp));
        bytes32 questionId = QuestionV2.getId(address(this), address(this), question.title, question.ancillaryData);
        address market = controller.predictMarketAddress(params.collateral, 0, questionId, params.curve, start);
        uint8 decimals = IERC20Metadata(params.collateral).decimals();
        (seedCost,) = IFTCurve(params.curve).simSeed(tokenIds, otAmounts, decimals, controller.getFeeRate(market));
    }
}
