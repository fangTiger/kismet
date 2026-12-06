// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {CommonBase} from "forge-std/Base.sol";
import {FTControllerV2} from "@ft/src/controllerv2/FTControllerV2.sol";
import {FTMarketV2} from "@ft/src/FTMarketV2.sol";
import {PowerCurve} from "@ft/src/curves/PowerCurve.sol";
import {Integrator} from "@ft/lib/Integrator.sol";
import {Market, MarketState} from "@ft/lib/Market.sol";
import {KismetAdaptor} from "../../src/kismet/KismetAdaptor.sol";
import {KismetRouter} from "../../src/kismet/KismetRouter.sol";
import {MockCollateral} from "../utils/MockCollateral.sol";

contract MarketHandler is CommonBase {
    error ClaimReceiptMismatch(uint256 reported, uint256 received);

    struct Trade {
        FTMarketV2 market;
        address trader;
        uint256 tokenId;
    }

    struct Settlement {
        bool recorded;
        uint256 pool;
        uint256 paid;
    }

    FTControllerV2 private immutable _CONTROLLER;
    KismetRouter private immutable _ROUTER;
    KismetAdaptor private immutable _ADAPTOR;
    PowerCurve private immutable _CURVE;
    MockCollateral private immutable _USDC;
    address private immutable _RESOLVER;
    address private immutable _PRIVILEGED;
    uint256 private immutable _TICK;
    FTMarketV2[] private _markets;
    // 最后一位是持有种子 OT 的 treasury，只参与领取。
    address[4] private _holders;

    mapping(address market => Settlement) public settlements;

    constructor(
        FTControllerV2 controller,
        KismetRouter router,
        KismetAdaptor adaptor,
        PowerCurve curve,
        MockCollateral usdc,
        address resolver,
        address privileged,
        FTMarketV2[] memory markets,
        address[4] memory holders
    ) {
        _CONTROLLER = controller;
        _ROUTER = router;
        _ADAPTOR = adaptor;
        _CURVE = curve;
        _USDC = usdc;
        _RESOLVER = resolver;
        _PRIVILEGED = privileged;
        _TICK = curve.tick();
        _markets = markets;
        _holders = holders;
    }

    function buyExactOt(uint256 marketSeed, uint256 traderSeed, uint256 outcomeSeed, uint256 sizeSeed) external {
        Trade memory trade = _selectTrade(marketSeed, traderSeed, outcomeSeed);
        if (!_canTrade(trade.market)) return;

        uint256 amount = _buySize(sizeSeed);
        (uint256 gross,) = _CURVE.calMintCostByOtDelta(address(trade.market), trade.tokenId, amount, "");
        (, uint256 feeBps) = _ROUTER.integratorConfig();
        uint256 paid = Integrator.addIntegratorFee(gross, feeBps);
        if (!_canBuy(trade, paid)) return;

        vm.prank(trade.trader);
        _ROUTER.buyExactOt(address(trade.market), trade.trader, trade.tokenId, amount, paid, "");
    }

    function buyWithCollateral(uint256 marketSeed, uint256 traderSeed, uint256 outcomeSeed, uint256 sizeSeed) external {
        Trade memory trade = _selectTrade(marketSeed, traderSeed, outcomeSeed);
        if (!_canTrade(trade.market)) return;

        uint256 amount = _buySize(sizeSeed);
        address market = address(trade.market);
        (uint256 gross,) = _CURVE.calMintCostByOtDelta(market, trade.tokenId, amount, "");
        (, uint256 feeBps) = _ROUTER.integratorConfig();
        if (!_canBuy(trade, Integrator.addIntegratorFee(gross, feeBps))) return;
        uint256 budget = Integrator.includeIntegratorFee(gross, feeBps);

        vm.prank(trade.trader);
        _ROUTER.buyWithCollateral(market, trade.trader, trade.tokenId, budget, 1, "", _guess(amount));
    }

    function sellExactOt(uint256 marketSeed, uint256 traderSeed, uint256 outcomeSeed, uint256 sizeSeed) external {
        Trade memory trade = _selectTrade(marketSeed, traderSeed, outcomeSeed);
        if (!_canTrade(trade.market)) return;

        uint256 amount = _sellSize(trade, sizeSeed);
        if (amount == 0) return;
        (uint256 gross,) = _CURVE.calRedeemValueByOtDelta(address(trade.market), trade.tokenId, amount, "");
        if (gross == 0) return;

        vm.prank(trade.trader);
        _ROUTER.sellExactOt(address(trade.market), trade.trader, trade.tokenId, amount, 1, "");
    }

    function sellForCollateral(uint256 marketSeed, uint256 traderSeed, uint256 outcomeSeed, uint256 sizeSeed) external {
        Trade memory trade = _selectTrade(marketSeed, traderSeed, outcomeSeed);
        if (!_canTrade(trade.market)) return;

        uint256 amount = _sellSize(trade, sizeSeed);
        if (amount == 0) return;
        address market = address(trade.market);
        (uint256 gross,) = _CURVE.calRedeemValueByOtDelta(market, trade.tokenId, amount, "");
        // 报价向上留一个 USDC 最小单位，覆盖曲线抵押品报价的向下取整。
        // 低于此金额时，两次取整可能超出求解器的容差。
        if (gross < 2_000) return;
        (, uint256 feeBps) = _ROUTER.integratorConfig();
        uint256 target = Integrator.subIntegratorFee(gross + 1, feeBps);

        vm.prank(trade.trader);
        _ROUTER.sellForCollateral(market, trade.trader, trade.tokenId, target, amount, 1, "", _guess(amount));
    }

    function resolve(uint256 marketSeed, uint256 outcomeSeed) external {
        FTMarketV2 market = _selectMarket(marketSeed);
        MarketState memory state = market.readState();
        bytes32 questionId = market.questionId();
        if (state.isFinalised || state.answer != 0 || block.timestamp < state.timestampEnd) return;
        if (_ADAPTOR.correctionCount(questionId) >= 3) return;

        vm.prank(_RESOLVER);
        _ADAPTOR.resolve(questionId, Market.toTokenId(outcomeSeed % state.numOutcomes), "resolution");
    }

    function correct(uint256 marketSeed, uint256 outcomeSeed) external {
        FTMarketV2 market = _selectMarket(marketSeed);
        MarketState memory state = market.readState();
        bytes32 questionId = market.questionId();
        if (state.isFinalised || state.answer == 0 || _ADAPTOR.correctionCount(questionId) >= 3) return;

        uint256 index = outcomeSeed % state.numOutcomes;
        uint256 answer = Market.toTokenId(index);
        if (answer == state.answer) answer = Market.toTokenId((index + 1) % state.numOutcomes);
        vm.prank(_RESOLVER);
        _ADAPTOR.resolve(questionId, answer, "correction");
    }

    function revoke(uint256 marketSeed) external {
        FTMarketV2 market = _selectMarket(marketSeed);
        MarketState memory state = market.readState();
        bytes32 questionId = market.questionId();
        if (state.isFinalised || state.answer == 0 || _ADAPTOR.correctionCount(questionId) >= 3) return;

        vm.prank(_RESOLVER);
        _ADAPTOR.unresolve(questionId);
    }

    function finalise(uint256 marketSeed) external {
        FTMarketV2 market = _selectMarket(marketSeed);
        MarketState memory state = market.readState();
        bytes32 questionId = market.questionId();
        if (state.isFinalised || state.answer == 0) return;
        if (block.timestamp < _ADAPTOR.resolvedAt(questionId) + _ADAPTOR.DISPUTE_WINDOW()) return;

        vm.prank(_PRIVILEGED);
        _ADAPTOR.finalise(questionId);
        _recordSettlement(market, state.totalMarketCap);
    }

    function settleTimeout(uint256 marketSeed, uint256 callerSeed) external {
        FTMarketV2 market = _selectMarket(marketSeed);
        MarketState memory state = market.readState();
        if (state.isFinalised || state.answer != 0) return;
        if (block.timestamp < uint256(state.timestampEnd) + _ADAPTOR.TIMEOUT_PERIOD()) return;

        bytes32 questionId = market.questionId();
        if (block.timestamp < _ADAPTOR.lastUnresolvedAt(questionId) + _ADAPTOR.DISPUTE_WINDOW()) return;
        vm.prank(_holders[callerSeed % _holders.length]);
        _ADAPTOR.settleTimeout(questionId);
        _recordSettlement(market, state.totalMarketCap);
    }

    function claim(uint256 marketSeed, uint256 holderSeed, bool viaRouter) external {
        FTMarketV2 market = _selectMarket(marketSeed);
        MarketState memory state = market.readState();
        if (!state.isFinalised || _CONTROLLER.isPaused()) return;

        address holder = _holders[holderSeed % _holders.length];
        (uint256[] memory ids, uint256[] memory amounts, bool hasOt) = _claimInputs(market, state, holder, viaRouter);
        if (!hasOt) return;

        uint256 beforeClaim = _USDC.balanceOf(holder);
        vm.prank(holder);
        uint256 reported =
            viaRouter ? _ROUTER.claimAllSimple(address(market), holder) : market.claim(holder, ids, amounts);
        uint256 received = _USDC.balanceOf(holder) - beforeClaim;
        if (received != reported) revert ClaimReceiptMismatch(reported, received);
        settlements[address(market)].paid += received;
    }

    function setPaused(bool pause) external {
        if (pause == _CONTROLLER.isPaused()) return;

        vm.prank(_PRIVILEGED);
        if (pause) _CONTROLLER.pause();
        else _CONTROLLER.unpause();
    }

    function advanceTime(uint256 timeSeed) external {
        vm.warp(block.timestamp + 1 + timeSeed % (3 days));
    }

    function _selectMarket(uint256 seed) private view returns (FTMarketV2) {
        return _markets[seed % _markets.length];
    }

    function _selectTrade(uint256 marketSeed, uint256 traderSeed, uint256 outcomeSeed)
        private
        view
        returns (Trade memory)
    {
        FTMarketV2 market = _selectMarket(marketSeed);
        uint256 count = _CONTROLLER.getNumOutcomes(market.questionId());
        return Trade({
            market: market,
            trader: _holders[traderSeed % (_holders.length - 1)],
            tokenId: Market.toTokenId(outcomeSeed % count)
        });
    }

    function _canTrade(FTMarketV2 market) private view returns (bool) {
        MarketState memory state = market.readState();
        return !_CONTROLLER.isPaused() && state.answer == 0 && !state.isFinalised
            && block.timestamp >= state.timestampStart && block.timestamp < state.timestampEnd;
    }

    function _canBuy(Trade memory trade, uint256 price) private view returns (bool) {
        (uint256 minBuy, uint256 maxBuy, uint256 maxPerMarket) = _ROUTER.tradeLimits();
        return price >= minBuy && price <= maxBuy && price <= _USDC.balanceOf(trade.trader)
            && _ROUTER.cumulativePaid(trade.trader, address(trade.market)) + price <= maxPerMarket;
    }

    function _buySize(uint256 seed) private view returns (uint256) {
        // 测试曲线在初始供应量下买入 10,000 个 OT 即达到默认买入下限。
        return (1_000_000 + seed % 9_000_001) * _TICK;
    }

    function _sellSize(Trade memory trade, uint256 seed) private view returns (uint256) {
        uint256 ticks = trade.market.balanceOf(trade.trader, trade.tokenId) / _TICK;
        return ticks == 0 ? 0 : (1 + seed % ticks) * _TICK;
    }

    function _guess(uint256 amount) private pure returns (bytes memory) {
        // 报价与执行用同一 tick 作为初始估值，0.1% 容差覆盖 USDC 取整。
        return abi.encode(amount, uint256(50), uint256(0.001 ether));
    }

    function _recordSettlement(FTMarketV2 market, uint256 pool) private {
        settlements[address(market)] = Settlement({recorded: true, pool: pool, paid: 0});
    }

    function _claimInputs(FTMarketV2 market, MarketState memory state, address holder, bool viaRouter)
        private
        view
        returns (uint256[] memory ids, uint256[] memory amounts, bool hasOt)
    {
        ids = new uint256[](state.numOutcomes);
        amounts = new uint256[](state.numOutcomes);
        for (uint256 i; i < state.numOutcomes; ++i) {
            uint256 id = Market.toTokenId(i);
            ids[i] = id;
            amounts[i] = market.balanceOf(holder, id);
            if (amounts[i] != 0 && (!viaRouter || Market.isWinner(state.answer, id))) hasOt = true;
        }
    }
}
