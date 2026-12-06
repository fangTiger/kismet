// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {Test} from "forge-std/Test.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IERC721Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {KismetBadge} from "../../src/kismet/KismetBadge.sol";

contract KismetBadgeTest is Test {
    bytes32 private constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant CLAIM_TYPEHASH = keccak256("Claim(address recipient,uint256 badgeType,uint256 expiry)");
    uint256 private constant BADGE_TYPE = 7;

    event Locked(uint256 tokenId);
    event BadgeClaimed(address indexed recipient, uint256 indexed badgeType, uint256 indexed tokenId);

    KismetBadge private badge;
    address private admin;
    address private alice;
    address private bob;
    address private signer;
    uint256 private signerKey;
    uint256 private expiry;

    function setUp() public {
        vm.warp(1_800_000_000);
        admin = makeAddr("badgeAdmin");
        alice = makeAddr("badgeAlice");
        bob = makeAddr("badgeBob");
        (signer, signerKey) = makeAddrAndKey("badgeSigner");
        badge = new KismetBadge(admin, signer);
        expiry = block.timestamp + 1 days;
    }

    function test_ValidSignatureMintsAtExpiryAndEmitsEvents() public {
        bytes memory signature = _sign(signerKey, alice, BADGE_TYPE, expiry);
        vm.warp(expiry);
        vm.expectEmit(address(badge));
        emit IERC721.Transfer(address(0), alice, 1);
        vm.expectEmit(address(badge));
        emit Locked(1);
        vm.expectEmit(address(badge));
        emit BadgeClaimed(alice, BADGE_TYPE, 1);

        vm.prank(alice);
        uint256 tokenId = badge.claim(BADGE_TYPE, expiry, signature);
        assertEq(tokenId, 1);
        assertEq(badge.ownerOf(tokenId), alice);
        assertEq(badge.balanceOf(alice), 1);
        assertTrue(badge.locked(tokenId));
    }

    function test_RejectsClaimByDifferentAddress() public {
        bytes memory signature = _sign(signerKey, alice, BADGE_TYPE, expiry);
        _expectInvalidSignature(bob, BADGE_TYPE, expiry, signature);
    }

    function test_RejectsExpiredSignature() public {
        bytes memory signature = _sign(signerKey, alice, BADGE_TYPE, expiry);
        vm.warp(expiry + 1);
        vm.expectRevert(KismetBadge.ClaimExpired.selector);
        vm.prank(alice);
        badge.claim(BADGE_TYPE, expiry, signature);
    }

    function test_RejectsChangedTypeOrExpiry() public {
        bytes memory signature = _sign(signerKey, alice, BADGE_TYPE, expiry);
        _expectInvalidSignature(alice, BADGE_TYPE + 1, expiry, signature);
        _expectInvalidSignature(alice, BADGE_TYPE, expiry + 1, signature);
    }

    function test_RejectsTamperedSignatureBytes() public {
        bytes memory signature = _sign(signerKey, alice, BADGE_TYPE, expiry);
        signature[64] = 0x00;
        vm.expectRevert(ECDSA.ECDSAInvalidSignature.selector);
        vm.prank(alice);
        badge.claim(BADGE_TYPE, expiry, signature);
    }

    function test_RejectsSignatureFromUnconfiguredSigner() public {
        (, uint256 wrongKey) = makeAddrAndKey("wrongBadgeSigner");
        _expectInvalidSignature(alice, BADGE_TYPE, expiry, _sign(wrongKey, alice, BADGE_TYPE, expiry));
    }

    function test_RejectsSignatureOnDifferentChainOrContract() public {
        bytes memory signature = _sign(signerKey, alice, BADGE_TYPE, expiry);
        uint256 originalChain = block.chainid;
        vm.chainId(originalChain + 1);
        _expectInvalidSignature(alice, BADGE_TYPE, expiry, signature);
        vm.chainId(originalChain);

        badge = new KismetBadge(admin, signer);
        _expectInvalidSignature(alice, BADGE_TYPE, expiry, signature);
    }

    function test_OneBadgePerAddressAndType() public {
        uint256 first = _claim(alice, BADGE_TYPE, signerKey);
        bytes memory freshSignature = _sign(signerKey, alice, BADGE_TYPE, expiry + 1);
        vm.expectRevert(KismetBadge.BadgeAlreadyClaimed.selector);
        vm.prank(alice);
        badge.claim(BADGE_TYPE, expiry + 1, freshSignature);

        assertNotEq(_claim(alice, BADGE_TYPE + 1, signerKey), first);
        assertNotEq(_claim(bob, BADGE_TYPE, signerKey), first);
        assertEq(badge.balanceOf(alice), 2);
        assertEq(badge.balanceOf(bob), 1);
    }

    function test_RejectsBothSafeTransfersAndAllApprovals() public {
        uint256 tokenId = _claim(alice, BADGE_TYPE, signerKey);
        bytes4 lockedError = KismetBadge.BadgeLocked.selector;
        vm.startPrank(alice);
        vm.expectRevert(lockedError);
        badge.transferFrom(alice, bob, tokenId);
        vm.expectRevert(lockedError);
        badge.safeTransferFrom(alice, bob, tokenId);
        vm.expectRevert(lockedError);
        badge.safeTransferFrom(alice, bob, tokenId, "data");
        vm.expectRevert(lockedError);
        badge.approve(bob, tokenId);
        vm.expectRevert(lockedError);
        badge.setApprovalForAll(bob, true);
        vm.expectRevert(lockedError);
        badge.setApprovalForAll(bob, false);
        vm.stopPrank();

        assertEq(badge.ownerOf(tokenId), alice);
        assertEq(badge.getApproved(tokenId), address(0));
        assertFalse(badge.isApprovedForAll(alice, bob));
    }

    function test_ReportsErc5192AndRejectsUnknownTokens() public {
        assertTrue(badge.supportsInterface(0xb45a3c0e));
        assertTrue(badge.supportsInterface(type(IERC721).interfaceId));
        assertTrue(badge.supportsInterface(0x01ffc9a7));
        assertFalse(badge.supportsInterface(0xffffffff));

        uint256 unknown = 99;
        bytes memory nonexistent = abi.encodeWithSelector(IERC721Errors.ERC721NonexistentToken.selector, unknown);
        vm.expectRevert(nonexistent);
        badge.locked(unknown);
        vm.expectRevert(nonexistent);
        badge.ownerOf(unknown);
        vm.expectRevert(nonexistent);
        badge.getApproved(unknown);
    }

    function test_OnlyDefaultAdminCanRotateSignerAndOldSignatureIsInvalid() public {
        (address nextSigner, uint256 nextKey) = makeAddrAndKey("nextBadgeSigner");
        bytes memory oldSignature = _sign(signerKey, alice, BADGE_TYPE, expiry);

        vm.expectRevert(
            abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, alice, bytes32(0))
        );
        vm.prank(alice);
        badge.setSigner(nextSigner);
        assertEq(badge.signer(), signer);

        vm.expectRevert(KismetBadge.InvalidSigner.selector);
        vm.prank(admin);
        badge.setSigner(address(0));
        assertEq(badge.signer(), signer);

        vm.prank(admin);
        badge.setSigner(nextSigner);
        assertEq(badge.signer(), nextSigner);
        _expectInvalidSignature(alice, BADGE_TYPE, expiry, oldSignature);
        assertEq(badge.ownerOf(_claim(alice, BADGE_TYPE, nextKey)), alice);
    }

    function _claim(address recipient, uint256 badgeType, uint256 key) private returns (uint256) {
        bytes memory signature = _sign(key, recipient, badgeType, expiry);
        vm.prank(recipient);
        return badge.claim(badgeType, expiry, signature);
    }

    function _expectInvalidSignature(address recipient, uint256 badgeType, uint256 expires, bytes memory signature)
        private
    {
        vm.expectRevert(KismetBadge.InvalidClaimSignature.selector);
        vm.prank(recipient);
        badge.claim(badgeType, expires, signature);
        assertEq(badge.balanceOf(recipient), 0);
    }

    function _sign(uint256 key, address recipient, uint256 badgeType, uint256 expires)
        private
        view
        returns (bytes memory)
    {
        bytes32 domain = keccak256(
            abi.encode(DOMAIN_TYPEHASH, keccak256("KismetBadge"), keccak256("1"), block.chainid, address(badge))
        );
        bytes32 data = keccak256(abi.encode(CLAIM_TYPEHASH, recipient, badgeType, expires));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, keccak256(abi.encodePacked(hex"1901", domain, data)));
        return abi.encodePacked(r, s, v);
    }
}
