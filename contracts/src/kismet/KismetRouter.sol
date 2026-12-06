// SPDX-License-Identifier: GPL-3.0-or-later
// 来源：42 FTRouterV2.sol（本仓库去 V1 版本），参见 contracts/UPSTREAM.md。
// Modified by Kismet: 固定集成费，加上按付款人与市场记账的限额、滑点保护及成交事件。
pragma solidity ^0.8.29;

import {
    AccessControlDefaultAdminRulesUpgradeable
} from "@openzeppelin/contracts-upgradeable/access/extensions/AccessControlDefaultAdminRulesUpgradeable.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {IFTMarketV2} from "@ft/src/interfaces/IFTMarketV2.sol";
import {IFTCurve} from "@ft/src/interfaces/IFTCurve.sol";
import {IRegistry} from "@ft/src/interfaces/IRegistry.sol";
import {Market, MarketDeployParams} from "@ft/lib/Market.sol";
import {TokenHelper} from "@ft/lib/TokenHelper.sol";
import {Errors} from "@ft/lib/Errors.sol";
import {Integrator} from "@ft/lib/Integrator.sol";
import {Call, Result} from "@ft/src/router/Multicallbackable.sol";
import {IFTControllerV2} from "@ft/src/interfaces/IFTControllerV2.sol";

/// @notice 交易和批量领奖始终使用 msg.sender，批量入口仅代理调用 Router 自身。
contract KismetRouter is AccessControlDefaultAdminRulesUpgradeable, ReentrancyGuardTransient, TokenHelper {
    uint256 public constant MAXIMUM_INTEGRATOR_FEE_BPS = 1000;

    IFTControllerV2 private immutable CONTROLLER_V2;

    /// @custom:storage-location erc7201:kismet.storage.Router
    struct RouterStorage {
        address integrator;
        uint16 integratorFeeBps;
        uint256 minBuy;
        uint256 maxBuy;
        uint256 maxPerMarket;
        mapping(address payer => mapping(address market => uint256 paid)) cumulativePaid;
    }

    // keccak256(abi.encode(uint256(keccak256("kismet.storage.Router")) - 1)) & ~bytes32(uint256(0xff))
    bytes32 private constant ROUTER_STORAGE_LOCATION =
        0x0228d82ce0123fb2e01a5918e123cd7c342b7cb69f21cd25f98f7c99fa441600;

    struct Trade {
        address market;
        address receiver;
        uint256 tokenId;
        uint256 otAmount;
    }

    struct TradeAmounts {
        address integrator;
        uint256 marketCollateral;
        uint256 userCollateral;
        uint256 protocolFee;
        uint256 integratorFee;
    }

    error BuyReceiverMustBePayer();
    error BuyBelowMinimum();
    error BuyAboveMaximum();
    error MarketBuyLimitExceeded();
    error InvalidTradeLimits();

    event TradeLimitsSet(uint256 minBuy, uint256 maxBuy, uint256 maxPerMarket);
    event IntegratorConfigSet(address indexed integrator, uint256 integratorFeeBps);
    event KismetBuy(
        address indexed user,
        address indexed market,
        uint256 indexed tokenId,
        uint256 paid,
        uint256 protocolFee,
        uint256 integratorFee,
        uint256 otOut
    );
    event KismetSell(
        address indexed user,
        address indexed market,
        uint256 indexed tokenId,
        uint256 netProceeds,
        uint256 protocolFee,
        uint256 integratorFee,
        uint256 otIn
    );

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor(address controllerV2_) {
        if (controllerV2_ == address(0)) revert Errors.MarketZeroAddress();
        CONTROLLER_V2 = IFTControllerV2(controllerV2_);
        _disableInitializers();
    }

    function initialize(address admin, address integrator, uint48 adminDelay) external initializer {
        __AccessControlDefaultAdminRules_init(adminDelay, admin);

        RouterStorage storage s = _routerStorage();
        _setIntegratorConfig(s, integrator, 100);
        s.minBuy = 1e6;
        s.maxBuy = 500e6;
        s.maxPerMarket = 2000e6;
        emit TradeLimitsSet(s.minBuy, s.maxBuy, s.maxPerMarket);
    }

    /// @notice 限额以 6 位小数 USDC 的最小单位计。
    function setTradeLimits(uint256 minBuy, uint256 maxBuy, uint256 maxPerMarket)
        external
        onlyRole(DEFAULT_ADMIN_ROLE)
    {
        if (minBuy == 0 || minBuy > maxBuy || maxBuy > maxPerMarket) {
            revert InvalidTradeLimits();
        }
        RouterStorage storage s = _routerStorage();
        s.minBuy = minBuy;
        s.maxBuy = maxBuy;
        s.maxPerMarket = maxPerMarket;
        emit TradeLimitsSet(minBuy, maxBuy, maxPerMarket);
    }

    function setIntegratorConfig(address integrator, uint256 feeBps) external onlyRole(DEFAULT_ADMIN_ROLE) {
        _setIntegratorConfig(_routerStorage(), integrator, feeBps);
    }

    function tradeLimits() external view returns (uint256 minBuy, uint256 maxBuy, uint256 maxPerMarket) {
        RouterStorage storage s = _routerStorage();
        return (s.minBuy, s.maxBuy, s.maxPerMarket);
    }

    function integratorConfig() external view returns (address integrator, uint256 feeBps) {
        RouterStorage storage s = _routerStorage();
        return (s.integrator, s.integratorFeeBps);
    }

    function cumulativePaid(address payer, address market) external view returns (uint256) {
        return _routerStorage().cumulativePaid[payer][market];
    }

    function multicall(Call[] calldata calls) external returns (Result[] memory returnDatas) {
        uint256 length = calls.length;
        returnDatas = new Result[](length);

        for (uint256 i = 0; i < length; ++i) {
            Call calldata call = calls[i];
            (bool success, bytes memory returnData) = address(this).delegatecall(call.callData);
            if (!success && !call.allowFailure) {
                assembly ("memory-safe") {
                    revert(add(32, returnData), mload(returnData))
                }
            }
            returnDatas[i] = Result({success: success, returnData: returnData});
        }
    }

    /// @notice 买入指定数量的 OT，实际扣款包含协议费与集成费。
    function buyExactOt(
        address market,
        address receiver,
        uint256 tokenId,
        uint256 otOut,
        uint256 maxCollateralIn,
        bytes calldata dataSwap
    ) external nonReentrant {
        MarketDeployParams memory params = _buyMarket(market, receiver);
        _buy(Trade(market, receiver, tokenId, otOut), params, maxCollateralIn, dataSwap);
    }

    /// @notice 在抵押品预算内买入，曲线按 tick 报价，实际扣款可能小于预算。
    function buyWithCollateral(
        address market,
        address receiver,
        uint256 tokenId,
        uint256 collateralBudget,
        uint256 minOtOut,
        bytes calldata dataSwap,
        bytes calldata dataGuess
    ) external nonReentrant {
        if (collateralBudget == 0) revert Errors.RouterInvalidSwapAmount();
        MarketDeployParams memory params = _buyMarket(market, receiver);
        uint256 budgetAfterFee = Integrator.subIntegratorFee(collateralBudget, _routerStorage().integratorFeeBps);
        (uint256 otOut,) = IFTCurve(params.curve).calOtDeltaByMintCost(market, tokenId, budgetAfterFee, dataGuess);
        if (otOut < minOtOut) revert Errors.RouterSlippage();

        _buy(Trade(market, receiver, tokenId, otOut), params, collateralBudget, dataSwap);
    }

    /// @notice 卖出指定数量的 OT，扣除两项手续费后的到账金额必须满足 minCollateralOut。
    function sellExactOt(
        address market,
        address receiver,
        uint256 tokenId,
        uint256 otIn,
        uint256 minCollateralOut,
        bytes calldata dataSwap
    ) external nonReentrant {
        MarketDeployParams memory params = _tradeMarket(market);
        _sell(Trade(market, receiver, tokenId, otIn), params, minCollateralOut, dataSwap);
    }

    /// @notice 反推目标净回款所需的 OT，实际到账可以低于目标，由 minCollateralOut 兜底。
    function sellForCollateral(
        address market,
        address receiver,
        uint256 tokenId,
        uint256 targetCollateralOut,
        uint256 maxOtIn,
        uint256 minCollateralOut,
        bytes calldata dataSwap,
        bytes calldata dataGuess
    ) external nonReentrant {
        if (targetCollateralOut == 0) revert Errors.RouterInvalidSwapAmount();
        MarketDeployParams memory params = _tradeMarket(market);
        uint256 targetBeforeFee =
            Integrator.includeIntegratorFee(targetCollateralOut, _routerStorage().integratorFeeBps);
        (uint256 otIn,) = IFTCurve(params.curve).calOtDeltaByRedeemValue(market, tokenId, targetBeforeFee, dataGuess);
        if (otIn > maxOtIn) revert Errors.RouterSlippage();

        _sell(Trade(market, receiver, tokenId, otIn), params, minCollateralOut, dataSwap);
    }

    /// @notice 一次领取调用者在该市场中所有获胜 OT 的回款。
    function claimAllSimple(address market, address receiver) external nonReentrant returns (uint256 payout) {
        _validateMarket(market);

        address registry = IFTMarketV2(market).registry();
        (,, uint256 numOutcomes,, uint256 answer, bool isFinalised) = IRegistry(registry).getConfig(market);

        if (answer == 0 || !isFinalised) revert Errors.RouterNotClaimableYet();

        uint256 counter = 0;
        uint256[] memory tokenIds = new uint256[](numOutcomes);
        uint256[] memory otToBurn = new uint256[](numOutcomes);

        for (uint256 i = 0; i < numOutcomes; ++i) {
            uint256 tokenId = Market.toTokenId(i);
            if (Market.isWinner(answer, tokenId)) {
                uint256 otBalance = IFTMarketV2(market).balanceOf(msg.sender, tokenId);
                tokenIds[counter] = tokenId;
                otToBurn[counter] = otBalance;
                _transferIn(market, tokenId, msg.sender, otBalance);
                counter++;
            }
        }

        assembly ("memory-safe") {
            mstore(tokenIds, counter)
            mstore(otToBurn, counter)
        }

        payout = IFTMarketV2(market).claim(receiver, tokenIds, otToBurn);
    }

    function controllerV2() external view returns (address) {
        return address(CONTROLLER_V2);
    }

    function isMarketVersion(address market) external view returns (uint8) {
        _validateMarket(market);
        return 2;
    }

    /// @dev 市场必须在 V2 Controller 中登记。
    function _validateMarket(address market) internal view {
        if (!CONTROLLER_V2.isMarket(market)) revert Errors.RouterInvalidMarket();
    }

    function _buyMarket(address market, address receiver) private view returns (MarketDeployParams memory) {
        if (receiver != msg.sender) revert BuyReceiverMustBePayer();
        return _tradeMarket(market);
    }

    function _tradeMarket(address market) private view returns (MarketDeployParams memory params) {
        _validateMarket(market);
        params = IFTMarketV2(market).readMarketDeployParams();
        if (params.parentTokenId != NULL_PARENT_ID || CONTROLLER_V2.isMarket(params.collateral)) {
            revert Errors.FactoryNestedCollateralNotAllowed();
        }
    }

    function _buy(
        Trade memory trade,
        MarketDeployParams memory params,
        uint256 maxCollateralIn,
        bytes calldata dataSwap
    ) private {
        if (trade.otAmount == 0) revert Errors.RouterInvalidSwapAmount();
        TradeAmounts memory amounts;
        (amounts.marketCollateral, amounts.protocolFee) = _quote(
            params.curve,
            abi.encodeCall(IFTCurve.calMintCostByOtDelta, (trade.market, trade.tokenId, trade.otAmount, dataSwap))
        );
        if (amounts.marketCollateral == 0) revert Errors.MarketZeroCostBasis();

        {
            RouterStorage storage s = _routerStorage();
            amounts.integrator = s.integrator;
            amounts.integratorFee = Integrator.calIntegratorFee(amounts.marketCollateral, s.integratorFeeBps);
            amounts.userCollateral = amounts.marketCollateral + amounts.integratorFee;
            if (amounts.userCollateral > maxCollateralIn) revert Errors.RouterSlippage();
            if (amounts.userCollateral < s.minBuy) revert BuyBelowMinimum();
            if (amounts.userCollateral > s.maxBuy) revert BuyAboveMaximum();
            uint256 newPaid = s.cumulativePaid[msg.sender][trade.market] + amounts.userCollateral;
            if (newPaid > s.maxPerMarket) revert MarketBuyLimitExceeded();
            s.cumulativePaid[msg.sender][trade.market] = newPaid;
        }

        _transferIn(params.collateral, NULL_PARENT_ID, msg.sender, amounts.userCollateral);
        _transferOut(params.collateral, NULL_PARENT_ID, amounts.integrator, amounts.integratorFee);
        _forceApprove(params.collateral, NULL_PARENT_ID, trade.market, amounts.marketCollateral);
        uint256 actualCost =
            IFTMarketV2(trade.market).mintCollateralToExactOt(trade.receiver, trade.tokenId, trade.otAmount, dataSwap);
        if (actualCost != amounts.marketCollateral) revert Errors.RouterDbCViolated();

        emit KismetBuy(
            msg.sender,
            trade.market,
            trade.tokenId,
            amounts.userCollateral,
            amounts.protocolFee,
            amounts.integratorFee,
            trade.otAmount
        );
    }

    function _sell(
        Trade memory trade,
        MarketDeployParams memory params,
        uint256 minCollateralOut,
        bytes calldata dataSwap
    ) private {
        if (trade.otAmount == 0) revert Errors.RouterInvalidSwapAmount();
        TradeAmounts memory amounts;
        (amounts.marketCollateral, amounts.protocolFee) = _quote(
            params.curve,
            abi.encodeCall(IFTCurve.calRedeemValueByOtDelta, (trade.market, trade.tokenId, trade.otAmount, dataSwap))
        );

        {
            RouterStorage storage s = _routerStorage();
            amounts.integrator = s.integrator;
            amounts.integratorFee = Integrator.calIntegratorFee(amounts.marketCollateral, s.integratorFeeBps);
            amounts.userCollateral = amounts.marketCollateral - amounts.integratorFee;
            if (amounts.userCollateral == 0) revert Errors.MarketZeroRedemption();
            if (amounts.userCollateral < minCollateralOut) revert Errors.RouterSlippage();

            uint256 paid = s.cumulativePaid[msg.sender][trade.market];
            s.cumulativePaid[msg.sender][trade.market] =
                paid > amounts.userCollateral ? paid - amounts.userCollateral : 0;
        }

        _transferIn(trade.market, trade.tokenId, msg.sender, trade.otAmount);
        uint256 actualProceeds =
            IFTMarketV2(trade.market).redeemExactOtToCollateral(address(this), trade.tokenId, trade.otAmount, dataSwap);
        if (actualProceeds != amounts.marketCollateral) revert Errors.RouterDbCViolated();

        _transferOut(params.collateral, NULL_PARENT_ID, trade.receiver, amounts.userCollateral);
        _transferOut(params.collateral, NULL_PARENT_ID, amounts.integrator, amounts.integratorFee);

        emit KismetSell(
            msg.sender,
            trade.market,
            trade.tokenId,
            amounts.userCollateral,
            amounts.protocolFee,
            amounts.integratorFee,
            trade.otAmount
        );
    }

    // 曲线接口的成交报价不是 view，Router 先以静态调用取得 PowerCurve 的报价，再和市场执行返回值核对。
    function _quote(address curve, bytes memory callData)
        private
        view
        returns (uint256 collateral, uint256 protocolFee)
    {
        (bool success, bytes memory result) = curve.staticcall(callData);
        if (!success) revert Errors.RouterStaticCallFailed();
        return abi.decode(result, (uint256, uint256));
    }

    function _setIntegratorConfig(RouterStorage storage s, address integrator, uint256 feeBps) private {
        if (feeBps > MAXIMUM_INTEGRATOR_FEE_BPS) revert Errors.RouterIntegratorFeeTooHigh();
        if (integrator == address(0) && feeBps > 0) revert Errors.RouterInvalidIntegrator();
        s.integrator = integrator;
        s.integratorFeeBps = uint16(feeBps);
        emit IntegratorConfigSet(integrator, feeBps);
    }

    function _routerStorage() private pure returns (RouterStorage storage s) {
        assembly ("memory-safe") {
            s.slot := ROUTER_STORAGE_LOCATION
        }
    }
}
