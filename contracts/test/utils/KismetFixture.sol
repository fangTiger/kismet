// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {FTMarketV2} from "@ft/src/FTMarketV2.sol";
import {MarketParams, QuestionParams} from "@ft/src/controllerv2/ControllerStorage.sol";
import {KismetAdaptor} from "../../src/kismet/KismetAdaptor.sol";
import {MockCollateral} from "./MockCollateral.sol";
import {V2Fixture} from "./V2Fixture.sol";

abstract contract KismetFixture is V2Fixture {
    uint256 internal constant DISPUTE_WINDOW = 24 hours;
    uint256 internal constant TIMEOUT_PERIOD = 7 days;
    address internal immutable finaliser = makeAddr("finaliser");
    KismetAdaptor internal adaptor;

    function setUp() public virtual override {
        super.setUp();
        _approveSeedSpender(usdc);
        _approveSeedSpender(collateral18);
    }

    function _registerAdaptor() internal override {
        adaptor = new KismetAdaptor(address(controller), address(this), DISPUTE_WINDOW);
        controller.setAdaptor(address(adaptor));
        adaptor.grantRole(adaptor.CREATOR_ROLE(), creator);
        adaptor.grantRole(adaptor.RESOLVER_ROLE(), creator);
        adaptor.grantRole(adaptor.FINALISER_ROLE(), finaliser);
    }

    function _approveSeedSpender(MockCollateral asset) private {
        vm.startPrank(creator);
        assertTrue(asset.approve(address(controller), 0));
        assertTrue(asset.approve(address(adaptor), type(uint256).max));
        vm.stopPrank();
    }

    function _openMarket(MockCollateral asset, string memory title, uint256 seed)
        internal
        override
        returns (FTMarketV2)
    {
        (QuestionParams memory question, MarketParams memory params) = _marketParams(address(asset), title);
        vm.prank(creator);
        (, address market) = adaptor.createMarket(question, params, seed);
        return FTMarketV2(market);
    }

    function _resolve(FTMarketV2 market, uint256 answer) internal override {
        bytes32 questionId = market.questionId();
        vm.prank(creator);
        adaptor.resolve(questionId, answer, "");
    }

    function _finalise(FTMarketV2 market, uint256 answer) internal override {
        bytes32 questionId = market.questionId();
        assertEq(controller.getOutcomeAnswer(questionId), answer);
        vm.prank(finaliser);
        adaptor.finalise(questionId);
    }
}
