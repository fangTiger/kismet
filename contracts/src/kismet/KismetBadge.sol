// SPDX-License-Identifier: GPL-3.0-or-later
pragma solidity ^0.8.29;

import {
    AccessControlDefaultAdminRules
} from "@openzeppelin/contracts/access/extensions/AccessControlDefaultAdminRules.sol";
import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";

interface IERC5192 {
    event Locked(uint256 tokenId);
    event Unlocked(uint256 tokenId);

    function locked(uint256 tokenId) external view returns (bool);
}

/// @notice 早期测试者可凭签名免费领取永久锁定的徽章。
contract KismetBadge is ERC721, IERC5192, EIP712, AccessControlDefaultAdminRules {
    bytes32 private constant CLAIM_TYPEHASH = keccak256("Claim(address recipient,uint256 badgeType,uint256 expiry)");

    address public signer;
    uint256 private _lastTokenId;
    mapping(address recipient => mapping(uint256 badgeType => bool claimed)) private _claimed;

    error InvalidSigner();
    error ClaimExpired();
    error InvalidClaimSignature();
    error BadgeAlreadyClaimed();
    error BadgeLocked();

    event BadgeClaimed(address indexed recipient, uint256 indexed badgeType, uint256 indexed tokenId);
    event SignerSet(address indexed previousSigner, address indexed newSigner);

    constructor(address admin, address signer_)
        ERC721("Kismet Badge", "KISMET")
        EIP712("KismetBadge", "1")
        AccessControlDefaultAdminRules(1 days, admin)
    {
        _setSigner(signer_);
    }

    /// @notice 签名绑定调用者、徽章类型和最后可领取的时间戳。
    function claim(uint256 badgeType, uint256 expiry, bytes calldata signature) external returns (uint256 tokenId) {
        if (block.timestamp > expiry) revert ClaimExpired();
        address recipient = msg.sender;
        if (_claimed[recipient][badgeType]) revert BadgeAlreadyClaimed();

        bytes32 digest = _hashTypedDataV4(keccak256(abi.encode(CLAIM_TYPEHASH, recipient, badgeType, expiry)));
        if (ECDSA.recover(digest, signature) != signer) revert InvalidClaimSignature();

        _claimed[recipient][badgeType] = true;
        tokenId = ++_lastTokenId;
        _mint(recipient, tokenId);
        emit Locked(tokenId);
        emit BadgeClaimed(recipient, badgeType, tokenId);
    }

    function setSigner(address newSigner) external onlyRole(DEFAULT_ADMIN_ROLE) {
        _setSigner(newSigner);
    }

    function locked(uint256 tokenId) external view returns (bool) {
        _requireOwned(tokenId);
        return true;
    }

    function supportsInterface(bytes4 interfaceId)
        public
        view
        override(ERC721, AccessControlDefaultAdminRules)
        returns (bool)
    {
        return interfaceId == type(IERC5192).interfaceId || super.supportsInterface(interfaceId);
    }

    function approve(address, uint256) public pure override {
        revert BadgeLocked();
    }

    function setApprovalForAll(address, bool) public pure override {
        revert BadgeLocked();
    }

    // 只允许从零地址铸造，所有转账入口都经过这一检查。
    function _update(address to, uint256 tokenId, address auth) internal override returns (address) {
        if (_ownerOf(tokenId) != address(0)) revert BadgeLocked();
        return super._update(to, tokenId, auth);
    }

    function _setSigner(address newSigner) private {
        if (newSigner == address(0)) revert InvalidSigner();
        emit SignerSet(signer, newSigner);
        signer = newSigner;
    }
}
