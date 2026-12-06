// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {FTMarketV2} from "@ft/src/FTMarketV2.sol";
import {Integrator} from "@ft/lib/Integrator.sol";
import {GovernanceFixture} from "../utils/GovernanceFixture.sol";
import {MockCollateral} from "../utils/MockCollateral.sol";

contract CollateralGovernanceTest is GovernanceFixture {
    uint256 private constant BUDGET = 100e6;
    FTMarketV2 private market;

    struct Snapshot {
        bytes32 financials;
        bytes32 marketState;
    }

    function setUp() public override {
        super.setUp();
        market = _openMarket(usdc, "Collateral blacklist", DEFAULT_SEED);
        _fundTrader(usdc, market, alice);
        _buyWithCollateral(market, alice, YES, BUDGET, 1, "");
    }

    function test_BlacklistedTreasuryRollsBackFeeBearingBuyAndSell() public {
        _assertFeeRecipientBlocksTrades(treasury);
    }

    function test_BlacklistedIntegratorRollsBackFeeBearingBuyAndSell() public {
        _assertFeeRecipientBlocksTrades(integrator);
    }

    function test_BlacklistedPayerRollsBackBuy() public {
        Snapshot memory beforeTrade = _block(market, alice);
        _expectBlacklisted(alice);
        _buyWithCollateral(market, alice, YES, BUDGET, 1, "");
        _assertUnchanged(market, beforeTrade);
    }

    function test_BlacklistedReceiverRollsBackBothSellEntrypoints() public {
        uint256 held = market.balanceOf(alice, YES);
        uint256 half = held / 2;
        uint256 size = half - half % curve.tick();
        (uint256 gross,) = curve.calRedeemValueByOtDelta(address(market), YES, size, "");
        uint256 target = Integrator.subIntegratorFee(gross, INTEGRATOR_BPS);
        bytes memory guess = abi.encode(size, uint256(50), uint256(0.001 ether));
        Snapshot memory beforeTrade = _block(market, bob);

        _expectBlacklisted(bob);
        vm.prank(alice);
        kismetRouter.sellExactOt(address(market), bob, YES, size, 1, "");
        _assertUnchanged(market, beforeTrade);

        _expectBlacklisted(bob);
        vm.prank(alice);
        kismetRouter.sellForCollateral(address(market), bob, YES, target, held, 1, "", guess);
        _assertUnchanged(market, beforeTrade);
    }

    function test_BlacklistedSellerCanSellToUnblockedReceiver() public {
        usdc.setBlacklisted(alice, true);
        uint256 beforeSeller = usdc.balanceOf(alice);
        uint256 beforeReceiver = usdc.balanceOf(bob);
        uint256 held = market.balanceOf(alice, YES);
        vm.prank(alice);
        kismetRouter.sellExactOt(address(market), bob, YES, held, 1, "");
        assertEq(usdc.balanceOf(alice), beforeSeller);
        assertGt(usdc.balanceOf(bob), beforeReceiver);
        assertEq(market.balanceOf(alice, YES), 0);
    }

    function test_BlacklistedClaimReceiverRollsBackDirectClaim() public {
        _settle(market, YES);
        uint256 held = market.balanceOf(alice, YES);
        uint256[] memory ids = new uint256[](1);
        uint256[] memory amounts = new uint256[](1);
        ids[0] = YES;
        amounts[0] = held;
        Snapshot memory beforeClaim = _block(market, bob);

        _expectBlacklisted(bob);
        vm.prank(alice);
        market.claim(bob, ids, amounts);
        _assertUnchanged(market, beforeClaim);
    }

    function test_BlacklistedTreasuryRollsBackClaimWhenNoWinningSupply() public {
        FTMarketV2 noWinner = _openMarket(usdc, "No winning supply", DEFAULT_SEED);
        _fundTrader(usdc, noWinner, treasury);
        _buyWithCollateral(noWinner, alice, NO, BUDGET, 1, "");
        _sellOt(noWinner, treasury, YES, DEFAULT_SEED, 1);
        assertEq(noWinner.totalSupply(YES), 0);
        _settle(noWinner, YES);
        uint256 pool = noWinner.totalMarketCap();
        assertGt(pool, 0);
        uint256 losingOt = noWinner.balanceOf(alice, NO);
        Snapshot memory beforeClaim = _block(noWinner, treasury);

        _expectBlacklisted(treasury);
        _claim(noWinner, alice, NO, losingOt);
        _assertUnchanged(noWinner, beforeClaim);

        usdc.setBlacklisted(treasury, false);
        uint256 treasuryBefore = usdc.balanceOf(treasury);
        assertEq(_claim(noWinner, alice, NO, losingOt), 0);
        assertEq(usdc.balanceOf(treasury) - treasuryBefore, pool);
        assertEq(noWinner.totalMarketCap(), 0);
    }

    function test_BlacklistedIntegratorDoesNotAffectDirectClaim() public {
        _settle(market, YES);
        usdc.setBlacklisted(integrator, true);
        uint256 integratorBefore = usdc.balanceOf(integrator);
        uint256 claimantBefore = usdc.balanceOf(alice);
        uint256 payout = _claim(market, alice, YES, market.balanceOf(alice, YES));
        assertGt(payout, 0);
        assertEq(usdc.balanceOf(alice) - claimantBefore, payout);
        assertEq(usdc.balanceOf(integrator), integratorBefore);
        assertEq(market.balanceOf(alice, YES), 0);
    }

    function test_ZeroProtocolFeeKeepsTreasuryOutOfTrades() public {
        vm.prank(PRIVILEGED);
        controller.setFeeRateOverride(address(market), 0, true);
        _assertTradesSkipZeroFeeRecipient(treasury, integrator);
    }

    function test_ZeroIntegratorFeeKeepsIntegratorOutOfTrades() public {
        vm.prank(PRIVILEGED);
        kismetRouter.setIntegratorConfig(integrator, 0);
        _assertTradesSkipZeroFeeRecipient(integrator, treasury);
    }

    function _assertFeeRecipientBlocksTrades(address feeRecipient) private {
        uint256 held = market.balanceOf(alice, YES);
        Snapshot memory beforeTrade = _block(market, feeRecipient);
        _expectBlacklisted(feeRecipient);
        _buyWithCollateral(market, alice, YES, BUDGET, 1, "");
        _assertUnchanged(market, beforeTrade);

        _expectBlacklisted(feeRecipient);
        _sellOt(market, alice, YES, held, 1);
        _assertUnchanged(market, beforeTrade);
    }

    function _assertTradesSkipZeroFeeRecipient(address blocked, address paid) private {
        usdc.setBlacklisted(blocked, true);
        uint256 blockedBefore = usdc.balanceOf(blocked);
        uint256 paidBefore = usdc.balanceOf(paid);
        uint256 otBefore = market.balanceOf(alice, YES);
        _buyWithCollateral(market, alice, YES, BUDGET, 1, "");
        uint256 newOt = market.balanceOf(alice, YES) - otBefore;
        assertGt(newOt, 0);
        assertEq(usdc.balanceOf(blocked), blockedBefore);
        assertGt(usdc.balanceOf(paid), paidBefore);

        paidBefore = usdc.balanceOf(paid);
        uint256 aliceBefore = usdc.balanceOf(alice);
        _sellOt(market, alice, YES, newOt, 1);
        assertEq(market.balanceOf(alice, YES), otBefore);
        assertEq(usdc.balanceOf(blocked), blockedBefore);
        assertGt(usdc.balanceOf(paid), paidBefore);
        assertGt(usdc.balanceOf(alice), aliceBefore);
    }

    function _block(FTMarketV2 target, address account) private returns (Snapshot memory) {
        usdc.setBlacklisted(account, true);
        return Snapshot({financials: _financialState(target), marketState: _marketState(target)});
    }

    function _assertUnchanged(FTMarketV2 target, Snapshot memory beforeCall) private view {
        assertEq(_financialState(target), beforeCall.financials, "USDC, OT or Router quota changed");
        assertEq(_marketState(target), beforeCall.marketState, "market state changed");
    }

    function _expectBlacklisted(address account) private {
        vm.expectRevert(abi.encodeWithSelector(MockCollateral.Blacklisted.selector, account));
    }
}
