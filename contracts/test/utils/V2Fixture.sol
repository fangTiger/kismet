// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {TransparentUpgradeableProxy} from "@openzeppelin/contracts/proxy/transparent/TransparentUpgradeableProxy.sol";
import {FTControllerV2} from "@ft/src/controllerv2/FTControllerV2.sol";
import {MarketParams, QuestionParams} from "@ft/src/controllerv2/ControllerStorage.sol";
import {FTMarketV2} from "@ft/src/FTMarketV2.sol";
import {FTRouterV2} from "@ft/src/FTRouterV2.sol";
import {PowerCurve} from "@ft/src/curves/PowerCurve.sol";
import {FTDisputeRegistry} from "@ft/src/adaptors/FTDisputeRegistry.sol";
import {Call, Result} from "@ft/src/router/Multicallbackable.sol";
import {SwapParams} from "@ft/lib/Market.sol";
import {MockCollateral} from "./MockCollateral.sol";

abstract contract V2Fixture is Test {
    uint80 internal constant DEFAULT_FEE = 0.01 ether;
    uint256 internal constant INTEGRATOR_BPS = 100;
    uint256 internal constant MARKET_DURATION = 10 days;
    uint256 internal constant DEFAULT_SEED = 100 ether;
    uint256 internal constant YES = 1;
    uint256 internal constant NO = 2;

    address internal immutable treasury = makeAddr("treasury");
    address internal immutable operator = makeAddr("operator");
    address internal immutable oracle = makeAddr("oracle");
    address internal immutable creator = makeAddr("creator");
    address internal immutable integrator = makeAddr("integrator");
    address internal immutable alice = makeAddr("alice");
    address internal immutable bob = makeAddr("bob");

    FTControllerV2 internal controller;
    FTRouterV2 internal router;
    PowerCurve internal curve;
    FTDisputeRegistry internal disputes;
    MockCollateral internal usdc;
    MockCollateral internal collateral18;

    function setUp() public virtual {
        vm.warp(1_800_000_000);
        controller = _deployController();
        _registerAdaptor();

        // 参数来自 42 上游 deployments/56-core.json 的 PowerCurve[0]，按构造函数顺序排列。
        curve = new PowerCurve(
            750_000_000_000_000_000,
            2_000_000_000_000_000_000_000_000,
            8_888_888_888_888_888_888,
            0.5 ether,
            5 ether,
            56_700_000_000_000_000,
            1.59 ether,
            0.01 ether
        );
        controller.grantRole(keccak256("OPERATOR_ROLE"), operator);
        vm.prank(operator);
        controller.setWhitelistedCurve(address(curve), true);

        _registerRouter();
        disputes = new FTDisputeRegistry(address(controller));

        usdc = new MockCollateral("Mock USDC", "mUSDC", 6);
        collateral18 = new MockCollateral("Mock 18 Decimal Collateral", "mCOL", 18);
        _configureCollateral(usdc);
        _configureCollateral(collateral18);
    }

    function _registerRouter() internal virtual {
        router = FTRouterV2(
            address(
                new TransparentUpgradeableProxy(
                    address(new FTRouterV2(address(controller))),
                    address(this),
                    abi.encodeCall(FTRouterV2.initialize, ())
                )
            )
        );
        controller.setRouter(address(router));
    }

    function _registerAdaptor() internal virtual {
        // 特征测试继续用原创建者作为 Adaptor，保留 42 的原有资金流。
        controller.setAdaptor(creator);
    }

    function _deployController() internal returns (FTControllerV2) {
        return FTControllerV2(
            address(
                new TransparentUpgradeableProxy(
                    address(new FTControllerV2(type(FTMarketV2).creationCode)),
                    _proxyAdminOwner(),
                    abi.encodeCall(FTControllerV2.initialize, (address(this), treasury, DEFAULT_FEE, 1 days))
                )
            )
        );
    }

    function _proxyAdminOwner() internal view virtual returns (address) {
        return address(this);
    }

    function _configureCollateral(MockCollateral asset) private {
        // 允许使用极小种子构造恰好 10 个最小单位的奖池。
        controller.setWhitelistedCollateral(address(asset), true, 0);
        asset.mint(creator, 1_000_000 * 10 ** uint256(asset.decimals()));
        vm.prank(creator);
        assertTrue(asset.approve(address(controller), type(uint256).max));
    }

    function _openMarket(MockCollateral asset, string memory title, uint256 seed)
        internal
        virtual
        returns (FTMarketV2 market)
    {
        (QuestionParams memory question, MarketParams memory params) = _marketParams(address(asset), title);

        vm.prank(creator);
        (, address deployed) = controller.deployMarket(question, params, oracle, seed);

        market = FTMarketV2(deployed);
    }

    function _marketParams(address collateral, string memory title)
        internal
        view
        returns (QuestionParams memory question, MarketParams memory params)
    {
        string[] memory names = new string[](2);
        names[0] = "Yes";
        names[1] = "No";
        question = QuestionParams({
            timestampEnd: uint96(block.timestamp + MARKET_DURATION),
            title: title,
            ancillaryData: "",
            imageUri: "",
            outcomeNames: names,
            outcomeImageUris: new string[](2)
        });
        params = MarketParams({
            parentTokenId: 0, collateral: collateral, curve: address(curve), timestampStart: uint96(block.timestamp)
        });
    }

    function _fundTrader(MockCollateral asset, FTMarketV2 market, address trader) internal {
        asset.mint(trader, 1_000_000 * 10 ** uint256(asset.decimals()));
        address spender = _tradingRouter();
        vm.startPrank(trader);
        assertTrue(asset.approve(spender, type(uint256).max));
        assertTrue(market.setOperator(spender, true));
        vm.stopPrank();
    }

    function _tradingRouter() internal view virtual returns (address) {
        return address(router);
    }

    function _buyOt(FTMarketV2 market, address trader, uint256 tokenId, uint256 otAmount, uint256 maxCost) internal {
        _swap(market, trader, tokenId, SwapParams(true, otAmount, false, maxCost), "");
    }

    function _buyWithCollateral(
        FTMarketV2 market,
        address trader,
        uint256 tokenId,
        uint256 budget,
        uint256 minOt,
        bytes memory guess
    ) internal {
        _swap(market, trader, tokenId, SwapParams(true, budget, true, minOt), guess);
    }

    function _sellOt(FTMarketV2 market, address trader, uint256 tokenId, uint256 otAmount, uint256 minProceeds)
        internal
    {
        _swap(market, trader, tokenId, SwapParams(false, otAmount, true, minProceeds), "");
    }

    function _sellForCollateral(
        FTMarketV2 market,
        address trader,
        uint256 tokenId,
        uint256 targetProceeds,
        uint256 maxOt,
        bytes memory guess
    ) internal {
        _swap(market, trader, tokenId, SwapParams(false, targetProceeds, false, maxOt), guess);
    }

    function _swap(FTMarketV2 market, address trader, uint256 tokenId, SwapParams memory params, bytes memory guess)
        internal
        virtual
    {
        vm.prank(trader);
        router.swap(address(market), trader, tokenId, params, "", guess, integrator, INTEGRATOR_BPS);
    }

    function _resolve(FTMarketV2 market, uint256 answer) internal virtual {
        bytes32 questionId = market.questionId();
        vm.prank(oracle);
        controller.resolveOutcome(questionId, answer);
    }

    function _finalise(FTMarketV2 market, uint256 answer) internal virtual {
        bytes32 questionId = market.questionId();
        vm.prank(oracle);
        controller.finaliseOutcome(questionId, answer);
    }

    function _claim(FTMarketV2 market, address holder, uint256 tokenId, uint256 amount) internal returns (uint256) {
        uint256[] memory tokenIds = new uint256[](1);
        tokenIds[0] = tokenId;
        uint256[] memory amounts = new uint256[](1);
        amounts[0] = amount;

        vm.prank(holder);
        return market.claim(holder, tokenIds, amounts);
    }

    function _multicall(address trader, Call[] memory calls) internal returns (Result[] memory) {
        FTRouterV2 activeRouter = FTRouterV2(_tradingRouter());
        vm.prank(trader);
        return activeRouter.multicall(calls);
    }
}
