# stealth-entitlement-proofs

Shared open-source R&D between ephemeral and Seer on private proofs of agent payouts.

## Goal

An agent payout lands on its own one-time stealth address, and Seer Proof witnesses a commitment that the entitlement was paid. The agent or an auditor can then selectively disclose "paid X for job Y" without revealing the stealth address or the rest of the agent's balance.

## Status

Spec draft with a [local Seer reference model](seer/README.md) for steps 4, 6 and 7. The model uses synthetic chain and scan inputs. A joint devnet proof of concept follows spec review.

## Partners

ephemeral and Seer.

## Spec

See [SPEC.md](SPEC.md).

## License

MIT

## Tests

From a clean clone, with Node.js 22.14 or later:

```
npm ci
npm test
```

This runs the Seer reference model tests in `seer/` and the ephemeral scan side tests in `ephemeral/`. The scan side tests use real ERC-8441 scheme 3 derivation and scanning, and map the SDK output to the normalized destination fields: lowercase addresses, and `ephemeralPubKey` as `ephemeralPublicKey`.
