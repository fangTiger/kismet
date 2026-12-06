// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {ProxyAdmin} from "@openzeppelin/contracts/proxy/transparent/ProxyAdmin.sol";
import {FTMarketV2} from "@ft/src/FTMarketV2.sol";
import {KismetFixture} from "./KismetFixture.sol";

abstract contract GovernanceFixture is KismetFixture {
    bytes32 internal constant ADMIN_ROLE = bytes32(0);
    bytes32 internal constant GUARDIAN_ROLE = keccak256("GUARDIAN_ROLE");
    bytes32 internal constant UNPAUSER_ROLE = keccak256("UNPAUSER_ROLE");
    bytes32 internal constant OPERATOR_ROLE = keccak256("OPERATOR_ROLE");
    bytes32 private constant PROXY_ADMIN_SLOT = 0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103;
    bytes32 private constant IMPLEMENTATION_SLOT = 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc;

    address internal immutable PRIVILEGED = makeAddr("privileged");

    function setUp() public virtual override {
        super.setUp();

        controller.grantRole(GUARDIAN_ROLE, PRIVILEGED);
        controller.grantRole(UNPAUSER_ROLE, PRIVILEGED);
        controller.grantRole(OPERATOR_ROLE, PRIVILEGED);
        adaptor.grantRole(adaptor.FINALISER_ROLE(), PRIVILEGED);

        controller.beginDefaultAdminTransfer(PRIVILEGED);
        kismetRouter.beginDefaultAdminTransfer(PRIVILEGED);
        adaptor.beginDefaultAdminTransfer(PRIVILEGED);
        (, uint48 acceptAfter) = controller.pendingDefaultAdmin();
        vm.warp(uint256(acceptAfter) + 1);

        // 与发布部署一致，由高权限持有方接受管理权并清理临时角色。
        vm.startPrank(PRIVILEGED);
        controller.acceptDefaultAdminTransfer();
        kismetRouter.acceptDefaultAdminTransfer();
        adaptor.acceptDefaultAdminTransfer();
        controller.revokeRole(OPERATOR_ROLE, operator);
        adaptor.revokeRole(adaptor.FINALISER_ROLE(), finaliser);
        // 分别使用高权限持有方管理的费用地址，便于单独验证资金路径。
        controller.setTreasury(treasury);
        kismetRouter.setIntegratorConfig(integrator, INTEGRATOR_BPS);
        vm.stopPrank();
    }

    function _proxyAdminOwner() internal view override returns (address) {
        return PRIVILEGED;
    }

    function _proxyAdmin(address proxy) internal view returns (ProxyAdmin) {
        return ProxyAdmin(address(uint160(uint256(vm.load(proxy, PROXY_ADMIN_SLOT)))));
    }

    function _implementation(address proxy) internal view returns (address) {
        return address(uint160(uint256(vm.load(proxy, IMPLEMENTATION_SLOT))));
    }

    function _finalise(FTMarketV2 market, uint256 answer) internal override {
        bytes32 questionId = market.questionId();
        assertEq(controller.getOutcomeAnswer(questionId), answer);
        vm.prank(PRIVILEGED);
        adaptor.finalise(questionId);
    }

    function _settle(FTMarketV2 market, uint256 answer) internal {
        vm.warp(controller.getOutcomeEnd(market.questionId()));
        _resolve(market, answer);
        vm.warp(block.timestamp + DISPUTE_WINDOW);
        _finalise(market, answer);
    }

    function _financialState(FTMarketV2 market) internal view returns (bytes32) {
        address[9] memory accounts = [
            alice,
            bob,
            treasury,
            integrator,
            creator,
            PRIVILEGED,
            address(market),
            address(kismetRouter),
            address(adaptor)
        ];
        uint256[9] memory collateralBalances;
        uint256[9] memory yesBalances;
        uint256[9] memory noBalances;
        uint256[9] memory quotas;
        for (uint256 i; i < accounts.length; ++i) {
            address account = accounts[i];
            collateralBalances[i] = usdc.balanceOf(account);
            yesBalances[i] = market.balanceOf(account, YES);
            noBalances[i] = market.balanceOf(account, NO);
            quotas[i] = kismetRouter.cumulativePaid(account, address(market));
        }
        return keccak256(abi.encode(collateralBalances, yesBalances, noBalances, quotas));
    }

    function _marketState(FTMarketV2 market) internal view returns (bytes32) {
        return keccak256(
            abi.encode(
                market.readState(),
                market.readMarketDeployParams(),
                market.totalSupplies(),
                market.marketCap(YES),
                market.marketCap(NO),
                controller.getFeeRate(address(market)),
                controller.getOutcomeNames(market.questionId())
            )
        );
    }
}
