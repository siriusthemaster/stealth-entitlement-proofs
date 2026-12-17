# ERC-8516 on the stealth side

Author: Sirius (@siriusthemaster)

One Foundry test, `test/StealthReceiveProtection.t.sol`, runs three steps against the ERC-8516 reference token:

1. A fresh one-time (stealth) address, a new key with no code, no ETH and no token state, receives a `ProtectedERC20` transfer from an arbitrary sender with no setup. `isReceiveProtected` is false.
2. A relayer submits `setReceiveProtectionWithSignature(account, DEFAULT_PROTECTION_LEVEL, submissionDeadline, signature)`, signed by the one-time key over the EIP-712 `SetReceiveProtection` struct. The one-time address sends nothing and needs no ETH. `isReceiveProtected` is true, and the same signature cannot be replayed.
3. A transfer from an unlisted sender reverts with `RecipientTransferNotAllowed`. As an extra check, a sender that the one-time address allowlisted still arrives. `setReceiveAllowed` keys on `msg.sender`, so that call comes from the one-time address and needs gas there.

## Vendored reference files

`src/erc-8516/` is copied unchanged from ethereum/ERCs PR 2213, head `radeksvarz/ERCs` at `bc6c0a5f0e011c366aa25dccd6b8af937eb94841`, `assets/erc-8516/`. Each of the 12 files matches its git blob hash at that commit. `ProtectedERC20` has no mint function, so the test adds one in a subclass.

Dependencies are git submodules: OpenZeppelin Contracts v5.7.0 (`cab19933`), remapped as `@openzeppelin-contracts-5/`, and forge-std v1.18.0 (`429be6ed`).

## Run

```
git submodule update --init --recursive
cd erc8516-stealth-test
forge test -vv
```

Result with forge 1.10.1 and solc 0.8.28: 1 passed, 0 failed.
