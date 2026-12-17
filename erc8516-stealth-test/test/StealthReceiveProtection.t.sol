// SPDX-License-Identifier: CC0-1.0
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ProtectedERC20} from "../src/erc-8516/ProtectedERC20.sol";
import {IERC8516} from "../src/erc-8516/interfaces/IERC8516.sol";
import {IERC8516SignedProtection} from "../src/erc-8516/interfaces/IERC8516SignedProtection.sol";

/// @dev ProtectedERC20 has no mint, so the test adds one. The reference contract is unchanged.
contract MintableProtectedERC20 is ProtectedERC20 {
    constructor() ProtectedERC20("Protected", "PRT") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @notice ERC-8516 on the stealth side: a fresh one-time address receives with no setup,
///         is protected by a relayed signature from its one-time key, then refuses an unlisted sender.
contract StealthReceiveProtectionTest is Test {
    bytes32 constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 constant SET_PROTECTION_TYPEHASH = keccak256(
        "SetReceiveProtection(address account,bytes32 protectionLevel,uint256 nonce,uint256 submissionDeadline)"
    );

    MintableProtectedERC20 token;
    uint256 oneTimeKey;
    address oneTime;
    address anySender = makeAddr("anySender");
    address relayer = makeAddr("relayer");
    address unlisted = makeAddr("unlisted");
    address listed = makeAddr("listed");

    function setUp() public {
        token = new MintableProtectedERC20();
        (oneTime, oneTimeKey) = makeAddrAndKey("one-time stealth key");
        token.mint(anySender, 1000);
        token.mint(unlisted, 1000);
        token.mint(listed, 1000);
    }

    function _signSetup(bytes32 level, uint256 nonce, uint256 deadline) internal view returns (bytes memory) {
        bytes32 domain = keccak256(
            abi.encode(DOMAIN_TYPEHASH, keccak256("Protected"), keccak256("1"), block.chainid, address(token))
        );
        assertEq(domain, token.DOMAIN_SEPARATOR(), "independent EIP-712 domain");
        bytes32 structHash = keccak256(abi.encode(SET_PROTECTION_TYPEHASH, oneTime, level, nonce, deadline));
        (uint8 v, bytes32 r, bytes32 s) =
            vm.sign(oneTimeKey, keccak256(abi.encodePacked("\x19\x01", domain, structHash)));
        return abi.encodePacked(r, s, v);
    }

    function test_stealthAddressReceivesThenIsProtectedBySignature() public {
        // The one-time address is fresh: no code, no ETH, no nonce, no token state.
        assertEq(oneTime.code.length, 0);
        assertEq(oneTime.balance, 0);
        assertEq(vm.getNonce(oneTime), 0);
        assertEq(token.balanceOf(oneTime), 0);
        assertEq(token.receiveProtectionSetupNonces(oneTime), 0);

        // Step 1: an arbitrary sender pays the fresh address with no setup.
        vm.prank(anySender);
        assertTrue(token.transfer(oneTime, 100));
        assertEq(token.balanceOf(oneTime), 100, "step 1: payment arrived");
        assertFalse(token.isReceiveProtected(oneTime), "step 1: not protected yet");

        // Step 2: a relayer submits the one-time key's signature for allowlist mode.
        bytes32 level = token.DEFAULT_PROTECTION_LEVEL();
        uint256 deadline = block.timestamp + 1 hours;
        bytes memory sig = _signSetup(level, 0, deadline);
        vm.prank(relayer);
        token.setReceiveProtectionWithSignature(oneTime, level, deadline, sig);
        assertTrue(token.isReceiveProtected(oneTime), "step 2: protected");
        assertEq(token.receiveProtectionLevel(oneTime), level, "step 2: allowlist mode");
        assertEq(token.receiveProtectionSetupNonces(oneTime), 1);
        // The one-time address itself sent nothing and still holds no ETH.
        assertEq(vm.getNonce(oneTime), 0);
        assertEq(oneTime.balance, 0);
        // The same signature cannot be replayed.
        vm.prank(relayer);
        vm.expectRevert(
            abi.encodeWithSelector(IERC8516SignedProtection.InvalidReceiveProtectionSetupSignature.selector, oneTime)
        );
        token.setReceiveProtectionWithSignature(oneTime, level, deadline, sig);

        // Step 3: an unlisted sender is refused.
        vm.prank(unlisted);
        vm.expectRevert(abi.encodeWithSelector(IERC8516.RecipientTransferNotAllowed.selector, unlisted, oneTime, 50));
        token.transfer(oneTime, 50);
        assertEq(token.balanceOf(oneTime), 100, "step 3: refused transfer did not land");

        // Extra: a sender the one-time address allowlisted still arrives. setReceiveAllowed
        // keys on msg.sender, so this is a call from the one-time address (it needs gas there).
        vm.prank(oneTime);
        token.setReceiveAllowed(listed, type(uint40).max);
        vm.prank(listed);
        assertTrue(token.transfer(oneTime, 25));
        assertEq(token.balanceOf(oneTime), 125, "extra: allowlisted sender arrives");
    }
}
