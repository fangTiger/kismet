// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {console2} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IFTCurve} from "@ft/src/interfaces/IFTCurve.sol";
import {IFTMarketV2} from "@ft/src/interfaces/IFTMarketV2.sol";
import {MarketParams, QuestionParams} from "@ft/src/controllerv2/ControllerStorage.sol";
import {QuestionV2} from "@ft/lib/QuestionV2.sol";
import {KismetAdaptor} from "../src/kismet/KismetAdaptor.sol";
import {KismetRouter} from "../src/kismet/KismetRouter.sol";
import {Deployment, IDeploymentController} from "./Deployment.s.sol";

contract Drill is Deployment {
    using SafeERC20 for IERC20;

    uint256 private constant YES = 1;
    uint256 private constant ALL_OUTCOMES = 3;

    struct Run {
        Manifest deployment;
        address trader;
        uint96 start;
        uint96 end;
        string title;
    }

    struct MarketCase {
        bytes32 questionId;
        address market;
        string title;
    }

    function run(uint8 stage) external {
        require(stage >= 1 && stage <= 3, "Stage must be 1, 2 or 3");
        Run memory d;
        d.deployment = _read("");
        require(d.deployment.config.disputeWindow < 1 days, "Use an independent short-window deployment");
        uint256 start = vm.envUint("DRILL_START");
        uint256 end = vm.envUint("DRILL_END");
        require(start > 0 && start < end && end <= type(uint96).max, "Invalid drill timestamps");
        d.start = uint96(start);
        d.end = uint96(end);
        d.trader = vm.envAddress("DRILL_TRADER");
        require(d.trader != address(0), "Drill trader required");
        d.title = vm.envString("DRILL_ID");
        require(bytes(d.title).length > 0, "Drill ID required");

        MarketCase memory normal = _market(d, " / normal");
        MarketCase memory timeout = _market(d, " / timeout");
        if (stage == 1 && block.timestamp < d.start) {
            _open(d, normal, timeout);
            console2.log(unicode"两个市场已准备，开盘时间戳", d.start);
            return;
        }

        IDeploymentController controller = IDeploymentController(d.deployment.addresses.controller);
        require(
            controller.isMarket(normal.market) && controller.isMarket(timeout.market), "Expected drill markets missing"
        );
        require(
            controller.getOutcomeEnd(normal.questionId) == d.end
                && controller.getOutcomeEnd(timeout.questionId) == d.end,
            "Drill market deadline mismatch"
        );
        if (stage == 1) {
            _trade(d, normal, timeout);
        } else if (stage == 2) {
            _resolve(d, normal, timeout);
        } else {
            _settle(d, normal, timeout);
        }
    }

    function _market(Run memory d, string memory suffix) private view returns (MarketCase memory m) {
        address adaptor = d.deployment.addresses.adaptor;
        m.title = string.concat(d.title, suffix);
        m.questionId = QuestionV2.getId(adaptor, adaptor, m.title, abi.encode(d.trader));
        m.market = IDeploymentController(d.deployment.addresses.controller)
            .predictMarketAddress(
                d.deployment.config.collateral, 0, m.questionId, d.deployment.addresses.curve, d.start
            );
    }

    function _open(Run memory d, MarketCase memory normal, MarketCase memory timeout) private {
        IDeploymentController controller = IDeploymentController(d.deployment.addresses.controller);
        KismetAdaptor adaptor = KismetAdaptor(d.deployment.addresses.adaptor);
        IERC20 collateral = IERC20(d.deployment.config.collateral);
        uint256 seed = vm.envOr("DRILL_SEED_OT", uint256(10_000 ether));
        require(seed > 0, "Drill seed must be positive");
        bool openNormal = !controller.isMarket(normal.market);
        bool openTimeout = !controller.isMarket(timeout.market);
        uint256 allowance;
        if (openNormal) allowance += _seedCost(d, controller, normal.market, seed);
        if (openTimeout) allowance += _seedCost(d, controller, timeout.market, seed);
        if (openNormal || openTimeout) {
            require(allowance <= vm.envOr("DRILL_SEED_ALLOWANCE", uint256(100e6)), "Drill seed exceeds spend cap");
            vm.startBroadcast(_hotKey(d));
            collateral.forceApprove(address(adaptor), allowance);
            if (openNormal) _createMarket(d, normal, adaptor, seed);
            if (openTimeout) _createMarket(d, timeout, adaptor, seed);
            collateral.forceApprove(address(adaptor), 0);
            vm.stopBroadcast();
        }
        console2.log(unicode"常规市场", normal.market);
        console2.log(unicode"超时市场", timeout.market);
    }

    function _seedCost(Run memory d, IDeploymentController controller, address market, uint256 seed)
        private
        view
        returns (uint256 cost)
    {
        uint256[] memory ids = new uint256[](2);
        uint256[] memory amounts = new uint256[](2);
        ids[0] = YES;
        ids[1] = 2;
        amounts[0] = seed;
        amounts[1] = seed;
        (cost,) = IFTCurve(d.deployment.addresses.curve).simSeed(ids, amounts, 6, controller.getFeeRate(market));
        require(cost >= d.deployment.config.collateralSeedMin, "Drill seed below minimum");
    }

    function _createMarket(Run memory d, MarketCase memory m, KismetAdaptor adaptor, uint256 seed) private {
        string[] memory outcomes = new string[](2);
        outcomes[0] = "Yes";
        outcomes[1] = "No";
        QuestionParams memory question =
            QuestionParams(d.end, m.title, abi.encode(d.trader), "", outcomes, new string[](2));
        MarketParams memory params =
            MarketParams(0, d.deployment.config.collateral, d.deployment.addresses.curve, d.start);
        (bytes32 questionId, address market) = adaptor.createMarket(question, params, seed);
        require(questionId == m.questionId && market == m.market, "Drill market prediction mismatch");
    }

    function _trade(Run memory d, MarketCase memory normal, MarketCase memory timeout) private {
        require(block.timestamp < d.end, "Trading already ended");
        uint256 traderKey = _traderKey(d);
        address trader = d.trader;
        KismetRouter router = KismetRouter(d.deployment.addresses.router);
        IERC20 collateral = IERC20(d.deployment.config.collateral);
        uint256 budget = vm.envOr("DRILL_BUY_BUDGET", uint256(10e6));
        uint256 sellOt = vm.envOr("DRILL_SELL_OT", uint256(1 ether));
        require(budget > 0 && sellOt > 0, "Invalid drill trade amounts");
        require(
            router.cumulativePaid(trader, normal.market) == 0 && router.cumulativePaid(trader, timeout.market) == 0,
            "Drill trading has already started"
        );

        vm.startBroadcast(traderKey);
        collateral.forceApprove(address(router), 2 * budget);
        router.buyWithCollateral(normal.market, trader, YES, budget, sellOt + 1, "", "");
        require(IFTMarketV2(normal.market).setOperator(address(router), true), "OT approval failed");
        router.sellExactOt(normal.market, trader, YES, sellOt, 1, "");
        require(IFTMarketV2(normal.market).setOperator(address(router), false), "OT approval reset failed");
        router.buyWithCollateral(timeout.market, trader, YES, budget, 1, "", "");
        collateral.forceApprove(address(router), 0);
        vm.stopBroadcast();
        console2.log(unicode"常规市场买入和卖出成功，超时市场买入成功");
    }

    function _resolve(Run memory d, MarketCase memory normal, MarketCase memory timeout) private {
        require(block.timestamp >= d.end, "Wait for the trading deadline");
        IDeploymentController controller = IDeploymentController(d.deployment.addresses.controller);
        KismetAdaptor adaptor = KismetAdaptor(d.deployment.addresses.adaptor);
        uint256 answer = controller.getOutcomeAnswer(normal.questionId);
        if (answer == YES) {
            console2.log(
                unicode"常规市场已有判定，最早终裁时间戳",
                adaptor.resolvedAt(normal.questionId) + adaptor.DISPUTE_WINDOW()
            );
            return;
        }
        require(answer == 0, "Unexpected normal market answer");
        require(
            IFTMarketV2(normal.market).balanceOf(d.trader, YES) > 0
                && IFTMarketV2(timeout.market).balanceOf(d.trader, YES) > 0,
            "Trader must hold positions in both drill markets"
        );
        string memory evidence = vm.envOr("DRILL_EVIDENCE_URI", string("urn:kismet:drill"));
        vm.broadcast(_hotKey(d));
        adaptor.resolve(normal.questionId, YES, evidence);
        console2.log(unicode"常规判定已加入广播队列。广播后按链上 resolvedAt 计算争议窗口。");
    }

    function _settle(Run memory d, MarketCase memory normal, MarketCase memory timeout) private {
        IDeploymentController controller = IDeploymentController(d.deployment.addresses.controller);
        KismetAdaptor adaptor = KismetAdaptor(d.deployment.addresses.adaptor);
        require(controller.getOutcomeAnswer(normal.questionId) == YES, "Run stage 2 first");
        uint256 finaliseAfter = adaptor.resolvedAt(normal.questionId) + adaptor.DISPUTE_WINDOW();
        uint256 timeoutAfter = uint256(d.end) + adaptor.TIMEOUT_PERIOD();
        require(block.timestamp >= finaliseAfter, "Wait for the dispute window");

        if (!controller.isFinalised(normal.questionId)) {
            uint256 finaliserKey = vm.envOr("FINALISER_KEY", uint256(0));
            if (finaliserKey == 0) {
                console2.log(unicode"请由多签向以下合约发送终裁调用，金额为 0", address(adaptor));
                console2.logBytes(abi.encodeCall(KismetAdaptor.finalise, (normal.questionId)));
            } else {
                require(vm.addr(finaliserKey) == d.deployment.config.highPriv, "Finaliser key does not match HIGH_PRIV");
                vm.broadcast(finaliserKey);
                adaptor.finalise(normal.questionId);
            }
        }

        uint256 traderKey = _traderKey(d);
        if (controller.isFinalised(normal.questionId)) _claim(normal.market, traderKey);
        if (block.timestamp < timeoutAfter) {
            console2.log(unicode"到达超时时间后再次执行阶段 3，时间戳", timeoutAfter);
            return;
        }
        if (!controller.isFinalised(timeout.questionId)) {
            vm.broadcast(traderKey);
            adaptor.settleTimeout(timeout.questionId);
        }
        require(controller.getOutcomeAnswer(timeout.questionId) == ALL_OUTCOMES, "Unexpected timeout outcome");
        _claim(timeout.market, traderKey);
    }

    function _claim(address marketAddress, uint256 traderKey) private {
        IFTMarketV2 market = IFTMarketV2(marketAddress);
        address trader = vm.addr(traderKey);
        uint256 held = market.balanceOf(trader, YES);
        if (held == 0) {
            console2.log(unicode"交易者在该市场已无可领取的 OT", marketAddress);
            return;
        }
        uint256[] memory ids = new uint256[](1);
        uint256[] memory amounts = new uint256[](1);
        ids[0] = YES;
        amounts[0] = held;
        vm.broadcast(traderKey);
        uint256 paid = market.claim(trader, ids, amounts);
        require(paid > 0, "No claim payout");
        console2.log(unicode"市场领奖到账，单位为 USDC 最小单位", marketAddress, paid);
    }

    function _traderKey(Run memory d) private view returns (uint256 key) {
        key = vm.envUint("TRADER_KEY");
        require(vm.addr(key) == d.trader, "Trader key does not match DRILL_TRADER");
    }

    function _hotKey(Run memory d) private view returns (uint256 key) {
        key = vm.envUint("HOT_WALLET_KEY");
        require(vm.addr(key) == d.deployment.config.hotWallet, "Hot key does not match HOT_WALLET");
    }
}
