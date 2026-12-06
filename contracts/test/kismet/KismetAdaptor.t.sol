// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {FTDisputeRegistry} from "@ft/src/adaptors/FTDisputeRegistry.sol";
import {FTMarketV2} from "@ft/src/FTMarketV2.sol";
import {MarketParams, QuestionParams} from "@ft/src/controllerv2/ControllerStorage.sol";
import {Errors} from "@ft/lib/Errors.sol";
import {HasFTEvents} from "@ft/lib/Event.sol";
import {Market} from "@ft/lib/Market.sol";
import {KismetAdaptor} from "../../src/kismet/KismetAdaptor.sol";
import {KismetFixture} from "../utils/KismetFixture.sol";

abstract contract KismetAdaptorTestBase is KismetFixture {
    function _withOutcomes(string memory title, uint256 count)
        internal
        view
        returns (QuestionParams memory question, MarketParams memory params)
    {
        (question, params) = _marketParams(address(usdc), title);
        question.outcomeNames = new string[](count);
        question.outcomeImageUris = new string[](count);
        for (uint256 i; i < count; ++i) {
            question.outcomeNames[i] = vm.toString(i + 1);
        }
    }

    function _expectedQuestionId(QuestionParams memory question) internal view returns (bytes32) {
        return keccak256(abi.encode(address(adaptor), address(adaptor), question.title, question.ancillaryData));
    }

    function _expectUnauthorized(address account, bytes32 role) internal {
        vm.expectRevert(abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, account, role));
        vm.prank(account);
    }
}

contract KismetAdaptorCreationTest is KismetAdaptorTestBase {
    function test_CreateMarket_RegistersAndSeedsThreeOutcomes() public {
        uint256 seed = 10_123.45 ether;
        (QuestionParams memory question, MarketParams memory params) = _withOutcomes("Three outcomes", 3);
        bytes32 questionId = _expectedQuestionId(question);
        address predicted =
            controller.predictMarketAddress(address(usdc), 0, questionId, address(curve), params.timestampStart);
        // 外部提前转入的余额不参与本次开市资金结算。
        usdc.mint(address(adaptor), 17);
        uint256 creatorBefore = usdc.balanceOf(creator);

        vm.expectEmit(true, true, true, true, address(controller));
        emit HasFTEvents.CreateNewQuestionV2(
            questionId,
            address(adaptor),
            address(adaptor),
            question.title,
            question.imageUri,
            question.timestampEnd,
            question.outcomeNames,
            question.outcomeImageUris,
            question.ancillaryData
        );
        vm.expectEmit(true, false, false, true, address(controller));
        emit HasFTEvents.CreateNewMarket(predicted, address(usdc), 0, questionId, address(curve), params.timestampStart);
        vm.prank(creator);
        (bytes32 actualQuestionId, address deployed) = adaptor.createMarket(question, params, seed);

        assertEq(actualQuestionId, questionId);
        assertEq(deployed, predicted);
        assertTrue(controller.isMarket(deployed));
        assertEq(controller.getOutcomeEnd(questionId), question.timestampEnd);
        assertEq(controller.getNumOutcomes(questionId), 3);
        assertTrue(adaptor.titleUsed(keccak256(bytes(question.title))));
        FTMarketV2 market = FTMarketV2(deployed);
        for (uint256 i; i < 3; ++i) {
            assertEq(market.balanceOf(treasury, Market.toTokenId(i)), seed);
            assertEq(market.balanceOf(creator, Market.toTokenId(i)), 0);
        }
        assertGt(usdc.balanceOf(treasury), 0);
        assertEq(usdc.balanceOf(deployed), market.totalMarketCap());
        assertEq(creatorBefore - usdc.balanceOf(creator), market.totalMarketCap() + usdc.balanceOf(treasury));
        assertEq(usdc.balanceOf(integrator), 0);
        assertEq(usdc.balanceOf(address(adaptor)), 17);
        assertEq(usdc.allowance(address(adaptor), address(controller)), 0);
    }

    function test_CreateMarket_RejectsOneOutcome() public {
        _expectInvalidOutcomeCount(1);
    }

    function test_CreateMarket_RejectsThirtyThreeOutcomes() public {
        _expectInvalidOutcomeCount(33);
    }

    function test_CreateMarket_RejectsDuplicateTitleEvenWhenQuestionIdDiffers() public {
        (QuestionParams memory question, MarketParams memory params) = _marketParams(address(usdc), "Same title");
        vm.prank(creator);
        (bytes32 questionId,) = adaptor.createMarket(question, params, DEFAULT_SEED);

        question.ancillaryData = "new information";
        assertNotEq(_expectedQuestionId(question), questionId);
        vm.expectRevert(KismetAdaptor.TitleAlreadyUsed.selector);
        vm.prank(creator);
        adaptor.createMarket(question, params, DEFAULT_SEED);
    }

    function test_CreateMarket_SeedBelowMinimumRollsBackAndExactMinimumSucceeds() public {
        (QuestionParams memory question, MarketParams memory params) = _marketParams(address(usdc), "Seed minimum");
        bytes32 questionId = _expectedQuestionId(question);
        address predicted =
            controller.predictMarketAddress(address(usdc), 0, questionId, address(curve), params.timestampStart);
        uint256[] memory tokenIds = new uint256[](2);
        uint256[] memory amounts = new uint256[](2);
        tokenIds[0] = YES;
        tokenIds[1] = NO;
        amounts[0] = DEFAULT_SEED;
        amounts[1] = DEFAULT_SEED;
        (uint256 exactCost,) = curve.simSeed(tokenIds, amounts, 6, DEFAULT_FEE);
        uint256 creatorBefore = usdc.balanceOf(creator);

        controller.setWhitelistedCollateral(address(usdc), true, exactCost + 1);
        vm.expectRevert(Errors.RegistrySeedBelowMinimum.selector);
        vm.prank(creator);
        adaptor.createMarket(question, params, DEFAULT_SEED);

        assertEq(usdc.balanceOf(creator), creatorBefore);
        assertEq(usdc.balanceOf(predicted), 0);
        assertEq(usdc.allowance(address(adaptor), address(controller)), 0);
        assertFalse(adaptor.titleUsed(keccak256(bytes(question.title))));
        assertFalse(controller.isMarket(predicted));
        assertEq(controller.getNumOutcomes(questionId), 0);

        controller.setWhitelistedCollateral(address(usdc), true, exactCost);
        vm.prank(creator);
        (, address deployed) = adaptor.createMarket(question, params, DEFAULT_SEED);
        assertEq(deployed, predicted);
        assertEq(creatorBefore - usdc.balanceOf(creator), exactCost);
    }

    function test_CreateMarket_RejectsNonCreator() public {
        (QuestionParams memory question, MarketParams memory params) = _marketParams(address(usdc), "Unauthorized");
        _expectUnauthorized(alice, adaptor.CREATOR_ROLE());
        adaptor.createMarket(question, params, DEFAULT_SEED);
    }

    function test_CreateMarket_QuotesSeedWithFeeOverrideAtPredictedAddress() public {
        uint256 seed = 10_123.45 ether;
        (QuestionParams memory question, MarketParams memory params) = _marketParams(address(usdc), "Seed fee override");
        params.timestampStart -= 1;
        address predicted = controller.predictMarketAddress(
            address(usdc), 0, _expectedQuestionId(question), address(curve), uint128(block.timestamp)
        );
        vm.prank(operator);
        controller.setFeeRateOverride(predicted, 0, true);
        uint256 creatorBefore = usdc.balanceOf(creator);

        vm.prank(creator);
        (, address deployed) = adaptor.createMarket(question, params, seed);

        assertEq(deployed, predicted);
        assertEq(usdc.balanceOf(treasury), 0);
        assertGt(usdc.balanceOf(deployed), 0);
        assertEq(creatorBefore - usdc.balanceOf(creator), usdc.balanceOf(deployed));
    }

    function test_Adaptor_UsesDeploymentWindowAndRejectsZero() public {
        KismetAdaptor shortWindow = new KismetAdaptor(address(controller), address(this), 5 minutes);
        assertEq(shortWindow.DISPUTE_WINDOW(), 5 minutes);
        assertEq(adaptor.DISPUTE_WINDOW(), DISPUTE_WINDOW);
        assertEq(shortWindow.TIMEOUT_PERIOD(), TIMEOUT_PERIOD);

        vm.expectRevert(KismetAdaptor.InvalidDisputeWindow.selector);
        new KismetAdaptor(address(controller), address(this), 0);
    }

    function test_Adaptor_HasNoMarketMutationEntrypoints() public {
        FTMarketV2 market = _openMarket(usdc, "Fixed market", DEFAULT_SEED);
        bytes32 questionId = market.questionId();
        uint128 end = controller.getOutcomeEnd(questionId);
        string[] memory names = new string[](1);
        names[0] = "Other";
        string[] memory images = new string[](1);
        uint256[] memory tokenIds = new uint256[](1);
        uint256[] memory amounts = new uint256[](1);
        tokenIds[0] = YES;
        amounts[0] = DEFAULT_SEED;

        _expectNoEntrypoint(abi.encodeCall(controller.modifyTimestampEnd, (questionId, end + 1)));
        _expectNoEntrypoint(abi.encodeCall(controller.addOutcomes, (questionId, names, images)));
        _expectNoEntrypoint(abi.encodeCall(controller.seedLiquidity, (address(market), tokenIds, amounts)));
        assertEq(controller.getOutcomeEnd(questionId), end);
        assertEq(controller.getNumOutcomes(questionId), 2);
        assertEq(market.totalSupply(YES), DEFAULT_SEED);
    }

    function test_Adaptor_RejectsNativeTransfer() public {
        vm.deal(alice, 1 ether);
        vm.prank(alice);
        (bool ok,) = address(adaptor).call{value: 1 ether}("");
        assertFalse(ok);
        assertEq(address(adaptor).balance, 0);
    }

    function _expectInvalidOutcomeCount(uint256 count) private {
        (QuestionParams memory question, MarketParams memory params) = _withOutcomes("Invalid outcome count", count);
        vm.expectRevert(KismetAdaptor.InvalidOutcomeCount.selector);
        vm.prank(creator);
        adaptor.createMarket(question, params, DEFAULT_SEED);
    }

    function _expectNoEntrypoint(bytes memory data) private {
        vm.prank(creator);
        (bool ok, bytes memory result) = address(adaptor).call(data);
        assertFalse(ok);
        assertEq(result.length, 0);
    }
}

contract KismetAdaptorResolutionTest is KismetAdaptorTestBase {
    FTMarketV2 private market;
    bytes32 private questionId;
    uint256 private end;

    function setUp() public override {
        super.setUp();
        market = _openMarket(usdc, "Resolution lifecycle", DEFAULT_SEED);
        questionId = market.questionId();
        end = controller.getOutcomeEnd(questionId);
    }

    function test_Resolve_RejectsOneSecondBeforeEndAndEmitsEvidenceAtEnd() public {
        vm.warp(end - 1);
        _expectResolveRevert(KismetAdaptor.DeadlineNotReached.selector, YES);
        assertEq(adaptor.resolvedAt(questionId), 0);

        vm.warp(end);
        string memory evidence = "ipfs://evidence";
        vm.expectEmit(true, false, false, true, address(adaptor));
        emit KismetAdaptor.Resolved(questionId, YES, evidence);
        vm.prank(creator);
        adaptor.resolve(questionId, YES, evidence);
        assertEq(controller.getOutcomeAnswer(questionId), YES);
        assertEq(adaptor.resolvedAt(questionId), end);
        assertEq(adaptor.correctionCount(questionId), 0);
    }

    function test_Resolve_RejectsEmptyMultipleAndOutOfRangeAnswers() public {
        vm.warp(end);
        _expectResolveRevert(Errors.RegistryInvalidAnswer.selector, 0);
        _expectResolveRevert(Errors.RegistryInvalidAnswer.selector, YES | NO);
        _expectResolveRevert(Errors.RegistryInvalidAnswer.selector, 1 << 2);
        assertEq(controller.getOutcomeAnswer(questionId), 0);
        assertEq(adaptor.resolvedAt(questionId), 0);
    }

    function test_Finalise_RejectsOneSecondEarlyAndEnablesClaimsAtBoundary() public {
        vm.warp(end);
        _resolve(market, YES);
        vm.warp(end + DISPUTE_WINDOW - 1);
        _expectFinaliseRevert(KismetAdaptor.DisputeWindowOpen.selector);
        vm.expectRevert(Errors.MarketNotFinalised.selector);
        _claim(market, treasury, YES, DEFAULT_SEED);

        vm.warp(end + DISPUTE_WINDOW);
        _finalise(market, YES);
        assertTrue(controller.isFinalised(questionId));
        assertGt(_claim(market, treasury, YES, DEFAULT_SEED), 0);
    }

    function test_Finalise_RejectsUnresolvedAndRevokedQuestions() public {
        vm.warp(end + DISPUTE_WINDOW);
        _expectFinaliseRevert(Errors.RegistryNotResolved.selector);
        _resolve(market, YES);
        _unresolve();

        vm.warp(end + 2 * DISPUTE_WINDOW);
        _expectFinaliseRevert(Errors.RegistryNotResolved.selector);
    }

    function test_Correction_RestartsWindowFromLatestResolution() public {
        _resolveAtEnd();
        vm.warp(end + 20 hours);
        _resolve(market, NO);
        assertEq(adaptor.resolvedAt(questionId), end + 20 hours);
        assertEq(adaptor.correctionCount(questionId), 1);
        vm.warp(end + 20 hours + DISPUTE_WINDOW - 1);
        _expectFinaliseRevert(KismetAdaptor.DisputeWindowOpen.selector);
        vm.warp(end + 20 hours + DISPUTE_WINDOW);
        _finalise(market, NO);
        assertTrue(controller.isFinalised(questionId));
    }

    function test_Correction_RejectsFourthDirectCorrection() public {
        _resolveAtEnd();
        _resolve(market, NO);
        _resolve(market, YES);
        _resolve(market, NO);
        vm.warp(end + 1);

        _expectResolveRevert(KismetAdaptor.CorrectionLimitReached.selector, YES);
        assertEq(controller.getOutcomeAnswer(questionId), NO);
        assertEq(adaptor.resolvedAt(questionId), end);
        assertEq(adaptor.correctionCount(questionId), 3);
    }

    function test_Correction_CountsReresolutionAfterRevocation() public {
        _resolveAtEnd();
        _resolve(market, NO);
        _resolve(market, YES);
        _unresolve();
        assertEq(controller.getOutcomeAnswer(questionId), 0);
        assertEq(adaptor.resolvedAt(questionId), end);
        assertEq(adaptor.correctionCount(questionId), 2);

        vm.warp(end + 1);
        _resolve(market, YES);
        assertEq(adaptor.correctionCount(questionId), 3);
        assertEq(adaptor.resolvedAt(questionId), end + 1);
        assertEq(controller.getOutcomeAnswer(questionId), YES);
    }

    function test_Correction_ExhaustionBlocksRevocationAndTimeout() public {
        _exhaustCorrections();

        vm.expectRevert(KismetAdaptor.UnresolveCorrectionLimitReached.selector);
        _unresolve();
        assertEq(controller.getOutcomeAnswer(questionId), NO);
        assertEq(adaptor.lastUnresolvedAt(questionId), 0);

        vm.warp(end + TIMEOUT_PERIOD + DISPUTE_WINDOW);
        vm.expectRevert(KismetAdaptor.AlreadyResolved.selector);
        _settleTimeout(questionId);
        assertFalse(controller.isFinalised(questionId));
    }

    function test_EmergencyResolve_ResetsWindowWithoutUsingCorrectionsAndEmitsEvidence() public {
        _exhaustCorrections();
        uint256 emergencyTime = end + DISPUTE_WINDOW;
        vm.warp(emergencyTime);
        string memory evidence = "ipfs://emergency-evidence";
        vm.expectEmit(true, false, false, true, address(adaptor));
        emit KismetAdaptor.EmergencyResolved(questionId, YES, evidence);
        vm.prank(finaliser);
        adaptor.emergencyResolve(questionId, YES, evidence);
        assertEq(controller.getOutcomeAnswer(questionId), YES);
        assertEq(adaptor.resolvedAt(questionId), emergencyTime);
        assertEq(adaptor.correctionCount(questionId), 3);

        vm.warp(emergencyTime + DISPUTE_WINDOW - 1);
        _expectFinaliseRevert(KismetAdaptor.DisputeWindowOpen.selector);
        vm.warp(emergencyTime + DISPUTE_WINDOW);
        _finalise(market, YES);
        assertTrue(controller.isFinalised(questionId));
    }

    function test_EmergencyResolve_RejectsNonFinaliser() public {
        _resolveAtEnd();
        _expectUnauthorized(creator, adaptor.FINALISER_ROLE());
        adaptor.emergencyResolve(questionId, NO, "");
    }

    function test_EmergencyResolve_PreservesRemainingCorrectionsAtDeadline() public {
        _resolveAtEnd();
        _resolve(market, NO);
        vm.prank(finaliser);
        adaptor.emergencyResolve(questionId, YES, "ipfs://emergency-evidence");

        assertEq(controller.getOutcomeAnswer(questionId), YES);
        assertEq(adaptor.correctionCount(questionId), 1);
    }

    function test_EmergencyResolve_RejectsBeforeDeadline() public {
        vm.warp(end - 1);
        _expectEmergencyResolveRevert(KismetAdaptor.DeadlineNotReached.selector, YES);
    }

    function test_EmergencyResolve_RejectsAfterFinalisation() public {
        _resolveAtEnd();
        vm.warp(end + DISPUTE_WINDOW);
        _finalise(market, YES);
        _expectEmergencyResolveRevert(Errors.RegistryAlreadyFinalised.selector, NO);
    }

    function test_EmergencyResolve_RejectsEmptyMultipleAndOutOfRangeAnswers() public {
        _resolveAtEnd();
        _expectEmergencyResolveRevert(Errors.RegistryInvalidAnswer.selector, 0);
        _expectEmergencyResolveRevert(Errors.RegistryInvalidAnswer.selector, YES | NO);
        _expectEmergencyResolveRevert(Errors.RegistryInvalidAnswer.selector, 1 << 2);
        assertEq(controller.getOutcomeAnswer(questionId), YES);
    }

    function test_Correction_BlocksFinalisationLaterInSameBlock() public {
        _resolveAtEnd();
        vm.warp(end + DISPUTE_WINDOW);
        _resolve(market, NO);
        _expectFinaliseRevert(KismetAdaptor.DisputeWindowOpen.selector);
        assertFalse(controller.isFinalised(questionId));
    }

    function test_FinalisedQuestion_RejectsCorrectionAndRevocation() public {
        _resolveAtEnd();
        vm.warp(end + DISPUTE_WINDOW);
        _finalise(market, YES);

        _expectResolveRevert(Errors.RegistryAlreadyFinalised.selector, NO);
        vm.expectRevert(Errors.RegistryAlreadyFinalised.selector);
        _unresolve();
        assertEq(controller.getOutcomeAnswer(questionId), YES);
        assertEq(adaptor.correctionCount(questionId), 0);
    }

    function test_Controller_RejectsDirectResolutionRevocationAndFinalisation() public {
        vm.warp(end);
        vm.expectRevert(Errors.RegistryOnlyOracle.selector);
        vm.prank(creator);
        controller.resolveOutcome(questionId, YES);
        _resolve(market, YES);

        vm.expectRevert(Errors.RegistryOnlyOracle.selector);
        vm.prank(creator);
        controller.unresolveOutcome(questionId);
        vm.warp(end + DISPUTE_WINDOW);
        vm.expectRevert(Errors.RegistryOnlyOracle.selector);
        vm.prank(finaliser);
        controller.finaliseOutcome(questionId, YES);
    }

    function test_Roles_RejectNonResolverAndHotWalletFinalisation() public {
        vm.warp(end);
        _expectUnauthorized(alice, adaptor.RESOLVER_ROLE());
        adaptor.resolve(questionId, YES, "");
        _resolve(market, YES);

        _expectUnauthorized(alice, adaptor.RESOLVER_ROLE());
        adaptor.unresolve(questionId);
        vm.warp(end + DISPUTE_WINDOW);
        _expectUnauthorized(creator, adaptor.FINALISER_ROLE());
        adaptor.finalise(questionId);
    }

    function test_Timeout_RejectsOneSecondEarlyAndSettlesAtSevenDays() public {
        vm.warp(end + TIMEOUT_PERIOD - 1);
        vm.expectRevert(KismetAdaptor.TimeoutNotReached.selector);
        _settleTimeout(questionId);

        vm.warp(end + TIMEOUT_PERIOD);
        vm.expectEmit(true, false, false, true, address(adaptor));
        emit KismetAdaptor.TimeoutSettled(questionId, YES | NO);
        _settleTimeout(questionId);

        assertTrue(controller.isFinalised(questionId));
        assertEq(controller.getOutcomeAnswer(questionId), YES | NO);
        assertEq(adaptor.resolvedAt(questionId), end + TIMEOUT_PERIOD);
        assertEq(adaptor.correctionCount(questionId), 0);
        assertEq(adaptor.lastUnresolvedAt(questionId), 0);
    }

    function test_Timeout_RejectsResolvedQuestionAndWaitsAfterRevocationBelowLimit() public {
        uint256 revokedAt = end + TIMEOUT_PERIOD;
        vm.warp(revokedAt);
        _resolve(market, YES);
        _resolve(market, NO);
        _resolve(market, YES);
        vm.expectRevert(KismetAdaptor.AlreadyResolved.selector);
        _settleTimeout(questionId);
        assertFalse(controller.isFinalised(questionId));

        _unresolve();
        assertEq(adaptor.lastUnresolvedAt(questionId), revokedAt);
        vm.expectRevert(KismetAdaptor.TimeoutNotReached.selector);
        _settleTimeout(questionId);
        vm.warp(revokedAt + DISPUTE_WINDOW - 1);
        vm.expectRevert(KismetAdaptor.TimeoutNotReached.selector);
        _settleTimeout(questionId);

        vm.warp(revokedAt + DISPUTE_WINDOW);
        _settleTimeout(questionId);
        assertTrue(controller.isFinalised(questionId));
        assertEq(controller.getOutcomeAnswer(questionId), YES | NO);
        assertEq(adaptor.correctionCount(questionId), 2);
        vm.expectRevert(KismetAdaptor.AlreadyResolved.selector);
        _settleTimeout(questionId);
    }

    function test_Timeout_ResolverRotationAllowsNewResolutionDuringRevocationWindow() public {
        uint256 revokedAt = end + TIMEOUT_PERIOD;
        vm.warp(revokedAt);
        _resolve(market, YES);
        _unresolve();

        bytes32 role = adaptor.RESOLVER_ROLE();
        address replacement = makeAddr("replacement resolver");
        adaptor.revokeRole(role, creator);
        adaptor.grantRole(role, replacement);
        _expectUnauthorized(creator, role);
        adaptor.resolve(questionId, NO, "");

        uint256 resolvedAgainAt = revokedAt + DISPUTE_WINDOW - 1;
        vm.warp(resolvedAgainAt);
        vm.prank(replacement);
        adaptor.resolve(questionId, NO, "urn:kismet:replacement");
        assertEq(adaptor.correctionCount(questionId), 1);
        assertEq(adaptor.resolvedAt(questionId), resolvedAgainAt);

        vm.expectRevert(KismetAdaptor.AlreadyResolved.selector);
        _settleTimeout(questionId);
        vm.warp(resolvedAgainAt + DISPUTE_WINDOW - 1);
        _expectFinaliseRevert(KismetAdaptor.DisputeWindowOpen.selector);
        vm.warp(resolvedAgainAt + DISPUTE_WINDOW);
        _finalise(market, NO);
        assertTrue(controller.isFinalised(questionId));
        assertEq(controller.getOutcomeAnswer(questionId), NO);
    }

    function test_Timeout_UsesAllThirtyTwoOutcomes() public {
        (QuestionParams memory question, MarketParams memory params) = _withOutcomes("Maximum outcomes", 32);
        vm.prank(creator);
        (bytes32 maxQuestionId,) = adaptor.createMarket(question, params, DEFAULT_SEED);
        vm.warp(end);
        vm.prank(creator);
        adaptor.resolve(maxQuestionId, 1 << 31, "");
        assertEq(controller.getOutcomeAnswer(maxQuestionId), 1 << 31);
        vm.prank(creator);
        adaptor.unresolve(maxQuestionId);

        vm.warp(end + TIMEOUT_PERIOD);
        _settleTimeout(maxQuestionId);
        assertEq(controller.getOutcomeAnswer(maxQuestionId), type(uint32).max);
        assertTrue(controller.isFinalised(maxQuestionId));
    }

    function test_Timeout_RollingPayoutIncludesTreasurySeedOt() public {
        uint256 seed = 0.92 ether;
        uint256 half = seed / 2;
        FTMarketV2 small = _openMarket(usdc, "Ten units split among all outcomes", seed);
        bytes32 smallQuestionId = small.questionId();
        address carol = makeAddr("carol");
        vm.startPrank(treasury);
        assertTrue(small.transfer(alice, YES, half));
        assertTrue(small.transfer(bob, YES, half));
        assertTrue(small.transfer(carol, NO, half));
        vm.stopPrank();

        vm.warp(end + TIMEOUT_PERIOD);
        _settleTimeout(smallQuestionId);
        assertEq(small.totalMarketCap(), 10);
        assertEq(_claim(small, alice, YES, half), 2);
        assertEq(_claim(small, bob, YES, half), 2);
        assertEq(_claim(small, carol, NO, half), 3);
        assertEq(_claim(small, treasury, NO, half), 3);
        assertEq(small.balanceOf(treasury, NO), 0);
        assertEq(small.totalMarketCap(), 0);
        assertEq(usdc.balanceOf(address(small)), 0);
    }

    function test_Timeout_DistributesOnlyRemainingPoolWithoutRefundingFees() public {
        uint256 seed = 10_123.45 ether;
        FTMarketV2 traded = _openMarket(usdc, "Seed and trading fees", seed);
        bytes32 tradedQuestionId = traded.questionId();
        _fundTrader(usdc, traded, alice);
        _buyOt(traded, alice, YES, seed, type(uint256).max);
        vm.warp(end - MARKET_DURATION / 4);
        _sellOt(traded, alice, YES, 2_345.67 ether, 1);

        uint256 pool = traded.totalMarketCap();
        uint256 treasuryFees = usdc.balanceOf(treasury);
        uint256 integratorFees = usdc.balanceOf(integrator);
        uint256 aliceBefore = usdc.balanceOf(alice);
        uint256 aliceOt = traded.balanceOf(alice, YES);
        assertGt(treasuryFees, 0);
        assertGt(integratorFees, 0);

        vm.warp(end + TIMEOUT_PERIOD);
        _settleTimeout(tradedQuestionId);
        assertEq(traded.totalMarketCap(), pool);
        assertEq(usdc.balanceOf(treasury), treasuryFees);
        assertEq(usdc.balanceOf(integrator), integratorFees);
        assertEq(usdc.balanceOf(alice), aliceBefore);

        uint256 alicePayout = _claim(traded, alice, YES, aliceOt);
        assertEq(alicePayout, pool * aliceOt / (aliceOt + 2 * seed));
        _claim(traded, treasury, YES, seed);
        _claim(traded, treasury, NO, seed);
        assertEq(usdc.balanceOf(alice) - aliceBefore, alicePayout);
        assertEq(usdc.balanceOf(treasury) - treasuryFees, pool - alicePayout);
        assertEq(usdc.balanceOf(integrator), integratorFees);
        assertEq(traded.totalMarketCap(), 0);
        assertEq(usdc.balanceOf(address(traded)), 0);
    }

    function test_Dispute_AllowsRegistrationBeforeFinalisationEvenAfterWindow() public {
        _resolveAtEnd();
        bytes memory evidence = "ipfs://counter-evidence";
        vm.expectEmit(true, true, false, true, address(disputes));
        emit HasFTEvents.DisputeAncillaryDataUpdated(questionId, alice, NO, evidence);
        vm.prank(alice);
        disputes.postDispute(questionId, evidence, NO);
        FTDisputeRegistry.DisputeAncillaryDataUpdate memory posted =
            disputes.getLatestDisputeAncillaryUpdate(questionId, alice);
        assertEq(posted.timestamp, end);
        assertEq(posted.answerProposed, NO);
        assertEq(posted.data, evidence);

        vm.warp(end + DISPUTE_WINDOW);
        vm.prank(bob);
        disputes.postDispute(questionId, "late evidence", NO);
        posted = disputes.getLatestDisputeAncillaryUpdate(questionId, bob);
        assertEq(posted.timestamp, end + DISPUTE_WINDOW);
        assertEq(controller.getOutcomeAnswer(questionId), YES);
        _finalise(market, YES);
        assertTrue(controller.isFinalised(questionId));

        vm.expectRevert(Errors.DRegistryQuestionAlreadyFinalised.selector);
        vm.prank(alice);
        disputes.postDispute(questionId, evidence, NO);
    }

    function test_Dispute_RejectsUnresolvedQuestionIncludingAfterRevocation() public {
        vm.expectRevert(Errors.DRegistryQuestionNotResolved.selector);
        vm.prank(alice);
        disputes.postDispute(questionId, "before resolution", NO);
        _resolveAtEnd();
        _unresolve();
        vm.expectRevert(Errors.DRegistryQuestionNotResolved.selector);
        vm.prank(alice);
        disputes.postDispute(questionId, "after revocation", NO);
    }

    function test_Pause_FreezesTradingAndClaimsButAllowsResolutionAndSettlement() public {
        FTMarketV2 other = _openMarket(usdc, "Paused timeout", DEFAULT_SEED);
        bytes32 otherQuestionId = other.questionId();
        // 本用例沿用原有小额成交，单独放宽最低额以验证暂停与恢复。
        kismetRouter.setTradeLimits(1, 500e6, 2000e6);
        _fundTrader(usdc, market, alice);
        _buyOt(market, alice, NO, DEFAULT_SEED, type(uint256).max);
        controller.grantRole(keccak256("GUARDIAN_ROLE"), operator);
        controller.grantRole(keccak256("UNPAUSER_ROLE"), finaliser);
        vm.prank(operator);
        controller.pause();

        vm.expectRevert(Errors.MarketPaused.selector);
        _buyOt(market, alice, NO, DEFAULT_SEED, type(uint256).max);
        vm.expectRevert(Errors.MarketPaused.selector);
        _sellOt(market, alice, NO, DEFAULT_SEED, 1);

        _resolveAtEnd();
        _resolve(market, NO);
        vm.warp(end + DISPUTE_WINDOW);
        _finalise(market, NO);
        assertTrue(controller.isFinalised(questionId));

        vm.warp(end + TIMEOUT_PERIOD);
        _settleTimeout(otherQuestionId);
        assertTrue(controller.isFinalised(otherQuestionId));
        vm.expectRevert(Errors.MarketPaused.selector);
        _claim(market, alice, NO, DEFAULT_SEED);

        vm.prank(finaliser);
        controller.unpause();
        assertGt(_claim(market, alice, NO, DEFAULT_SEED), 0);
    }

    function _resolveAtEnd() private {
        vm.warp(end);
        _resolve(market, YES);
    }

    function _exhaustCorrections() private {
        _resolveAtEnd();
        _resolve(market, NO);
        _resolve(market, YES);
        _resolve(market, NO);
    }

    function _expectEmergencyResolveRevert(bytes4 errorSelector, uint256 answer) private {
        vm.expectRevert(errorSelector);
        vm.prank(finaliser);
        adaptor.emergencyResolve(questionId, answer, "");
    }

    function _expectResolveRevert(bytes4 errorSelector, uint256 answer) private {
        vm.expectRevert(errorSelector);
        vm.prank(creator);
        adaptor.resolve(questionId, answer, "");
    }

    function _expectFinaliseRevert(bytes4 errorSelector) private {
        vm.expectRevert(errorSelector);
        vm.prank(finaliser);
        adaptor.finalise(questionId);
    }

    function _unresolve() private {
        vm.prank(creator);
        adaptor.unresolve(questionId);
    }

    function _settleTimeout(bytes32 id) private {
        vm.prank(alice);
        adaptor.settleTimeout(id);
    }
}
