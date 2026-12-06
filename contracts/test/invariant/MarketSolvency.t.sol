// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {FTMarketV2} from "@ft/src/FTMarketV2.sol";
import {MarketParams, QuestionParams} from "@ft/src/controllerv2/ControllerStorage.sol";
import {Market, MarketState} from "@ft/lib/Market.sol";
import {GovernanceFixture} from "../utils/GovernanceFixture.sol";
import {MarketHandler} from "./MarketHandler.sol";

contract MarketSolvencyTest is GovernanceFixture {
    MarketHandler private handler;
    FTMarketV2[] private markets;
    address[4] private holders;

    function setUp() public override {
        super.setUp();
        holders = [alice, bob, makeAddr("carol"), treasury];
        _addMarket("One day market", 1 days, 2);
        _addMarket("Three day market", 3 days, 3);
        _addMarket("Six day market", 6 days, 4);
        handler =
            new MarketHandler(controller, kismetRouter, adaptor, curve, usdc, creator, PRIVILEGED, markets, holders);

        bytes4[] memory selectors = new bytes4[](12);
        selectors[0] = MarketHandler.buyExactOt.selector;
        selectors[1] = MarketHandler.buyWithCollateral.selector;
        selectors[2] = MarketHandler.sellExactOt.selector;
        selectors[3] = MarketHandler.sellForCollateral.selector;
        selectors[4] = MarketHandler.resolve.selector;
        selectors[5] = MarketHandler.correct.selector;
        selectors[6] = MarketHandler.revoke.selector;
        selectors[7] = MarketHandler.finalise.selector;
        selectors[8] = MarketHandler.settleTimeout.selector;
        selectors[9] = MarketHandler.claim.selector;
        selectors[10] = MarketHandler.setPaused.selector;
        selectors[11] = MarketHandler.advanceTime.selector;
        targetContract(address(handler));
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
    }

    function invariant_EachMarketStaysSolventAndRouterHasNoResidue() public view {
        assertEq(usdc.balanceOf(address(kismetRouter)), 0, "Router holds USDC");
        for (uint256 i; i < markets.length; ++i) {
            _assertSolvency(markets[i]);
        }
    }

    function afterInvariant() public {
        // 每轮都结清随机序列尚未结束的市场，使全额兑付断言每轮实际执行。
        handler.setPaused(false);
        uint256 latestEnd = controller.getOutcomeEnd(markets[markets.length - 1].questionId());
        uint256 timeoutAt = latestEnd + TIMEOUT_PERIOD;
        uint256 disputeEnd = block.timestamp + DISPUTE_WINDOW;
        vm.warp(timeoutAt > disputeEnd ? timeoutAt : disputeEnd);

        for (uint256 i; i < markets.length; ++i) {
            handler.finalise(i);
            handler.settleTimeout(i, i);
            for (uint256 j; j < holders.length; ++j) {
                handler.claim(i, j, false);
            }
            assertTrue(controller.isFinalised(markets[i].questionId()));
            assertEq(markets[i].totalMarketCap(), 0, "unpaid market cap after all holders claimed");
            assertEq(usdc.balanceOf(address(markets[i])), 0, "USDC left after all holders claimed");
        }
        invariant_EachMarketStaysSolventAndRouterHasNoResidue();
    }

    function test_HandlerExecutesBothTradeEntrypointsAndDrainsAllMarkets() public {
        handler.buyExactOt(0, 0, 0, 2_500_000);
        handler.buyWithCollateral(1, 1, 1, 2_500_000);
        uint256 aliceOt = markets[0].balanceOf(alice, YES);
        uint256 bobOt = markets[1].balanceOf(bob, NO);
        assertGt(aliceOt, 0);
        assertGt(bobOt, 0);

        handler.sellExactOt(0, 0, 0, 49_999);
        handler.sellForCollateral(1, 1, 1, 49_999);
        assertLt(markets[0].balanceOf(alice, YES), aliceOt);
        assertLt(markets[1].balanceOf(bob, NO), bobOt);
        invariant_EachMarketStaysSolventAndRouterHasNoResidue();

        handler.advanceTime(1 days - 1);
        bytes32 questionId = markets[0].questionId();
        handler.resolve(0, 0);
        assertEq(controller.getOutcomeAnswer(questionId), YES);
        handler.correct(0, 1);
        assertEq(controller.getOutcomeAnswer(questionId), NO);
        handler.revoke(0);
        assertEq(controller.getOutcomeAnswer(questionId), 0);
        handler.resolve(0, 0);
        handler.advanceTime(DISPUTE_WINDOW - 1);
        handler.finalise(0);
        assertTrue(controller.isFinalised(questionId));

        handler.setPaused(true);
        handler.claim(0, 0, true);
        assertGt(markets[0].balanceOf(alice, YES), 0);
        handler.setPaused(false);
        handler.claim(0, 0, true);
        assertEq(markets[0].balanceOf(alice, YES), 0);
        afterInvariant();
        assertEq(controller.getOutcomeAnswer(markets[1].questionId()), 7);
        assertEq(controller.getOutcomeAnswer(markets[2].questionId()), 15);
    }

    function _assertSolvency(FTMarketV2 market) private view {
        address marketAddress = address(market);
        MarketState memory state = market.readState();
        uint256 balance = usdc.balanceOf(marketAddress);
        assertGe(balance, state.totalMarketCap, "market is undercollateralized");

        uint256 winningSupply;
        uint256 winningHoldings;
        for (uint256 i; i < state.numOutcomes; ++i) {
            uint256 tokenId = Market.toTokenId(i);
            assertEq(market.balanceOf(address(kismetRouter), tokenId), 0, "Router holds OT");
            if (!Market.isWinner(state.answer, tokenId)) continue;
            winningSupply += market.totalSupply(tokenId);
            for (uint256 j; j < holders.length; ++j) {
                winningHoldings += market.balanceOf(holders[j], tokenId);
            }
        }
        if (!state.isFinalised) return;

        (bool recorded, uint256 pool, uint256 paid) = handler.settlements(marketAddress);
        assertTrue(recorded, "finalisation did not record a pool");
        assertLe(paid, pool, "claims exceed the finalisation pool");
        assertEq(paid + state.totalMarketCap, pool, "claims and remaining cap do not conserve the pool");
        assertEq(winningHoldings, winningSupply, "winning OT escaped tracked holders");
        if (winningHoldings == 0) {
            assertEq(state.totalMarketCap, 0, "market cap after last winning claim");
            assertEq(balance, 0, "USDC after last winning claim");
        }
    }

    function _addMarket(string memory title, uint96 duration, uint256 outcomes) private {
        (QuestionParams memory question, MarketParams memory params) = _marketParams(address(usdc), title);
        question.timestampEnd = uint96(block.timestamp) + duration;
        question.outcomeNames = new string[](outcomes);
        question.outcomeImageUris = new string[](outcomes);
        for (uint256 i; i < outcomes; ++i) {
            question.outcomeNames[i] = vm.toString(i);
        }
        vm.prank(creator);
        (, address deployed) = adaptor.createMarket(question, params, DEFAULT_SEED);
        FTMarketV2 market = FTMarketV2(deployed);
        markets.push(market);
        for (uint256 i; i < holders.length; ++i) {
            _fundTrader(usdc, market, holders[i]);
        }
    }
}
