# Spec: stealth entitlement proofs (draft)

Status: spec draft, open for review by ephemeral and Seer.

## Problem

Agents that are paid for work (jobs, bounties, API calls, inference) often need to prove to a third party that a specific entitlement was paid, for example "paid X for job Y". Today that proof usually means revealing the receiving address or account history, which links the agent's income and balance to its identity.

Stealth addresses (ERC-5564) let each payment land on a fresh one-time address, so payments to the same agent are not trivially linkable on-chain. What is missing is a way to prove a statement about such a payment to a verifier without revealing the stealth address or the rest of the agent's balance.

## Actors

- **Payer**: the party that owes and sends the payout for a job.
- **Agent**: the recipient of the payout. It publishes a stealth meta-address and owns the viewing and spending keys.
- **Announcer**: the ERC-5564 Announcer contract that records announcements of stealth payments.
- **Seer Proof**: the witnessing and selective disclosure layer provided by Seer.
- **Verifier**: the agent itself, an auditor, or any other party that needs to check a disclosed statement such as "paid X for job Y".

## Flow

**Before step 2**, agree on a unique job, chain, asset, payer, amount and one-time agent verification key. After derivation, the payer salts and commits to the terms and destination. Use a single global witness roster across jobs. Pin the commitment with the agent, witnesses and verifier before paying. This adds no pre-payment scan.

1. **Derive**: the payer takes the agent's stealth meta-address and derives a one-time stealth address, together with the ephemeral public key and view tag used for scanning.
2. **Pay**: the payer transfers the payout for job Y to that stealth address.
3. **Announce**: the payer (or a relayer acting for it) emits an ERC-5564 announcement with the stealth address, the ephemeral public key and metadata.
4. **Witness**: each witness checks the registered commitment against a finalized transfer and matching announcement. The settlement digest binds the job terms, both log locators and a private salt. At least three of four witnesses sign the same statement binding the job, commitment and settlement. An announcement alone is insufficient.
5. **Scan**: the agent scans announcements with its viewing key, detects the payment meant for it and derives the stealth private key to control the funds.
6. **Selective disclosure**: after a matching scan, the agent signs the witnessed statement for the verifier’s audience and fresh challenge. The agent or its delegate presents the signatures and opaque settlement digest.
7. **Verify**: the verifier reconstructs the statement from independently pinned terms, commitment and witness keys. Check the quorum, agent signature and unused challenge before accepting “paid X for job Y”.

## What each side provides

**ephemeral**

- Stealth address derivation from a meta-address, payment metadata and announcement generation.
- Scanning of announcements and recovery of stealth keys.
- Reference code: [siriusthemaster/erc8441-ts](https://github.com/siriusthemaster/erc8441-ts) and [siriusthemaster/stealth-receive](https://github.com/siriusthemaster/stealth-receive). Lifecycle material: [siriusthemaster/erc8441-hegota-lifecycle](https://github.com/siriusthemaster/erc8441-hegota-lifecycle).
- Input on how ERC-8441 receiving fits the flow.

**Seer**

- Witnessing of the entitlement commitment through Seer Proof.
- Selective disclosure and verification of statements about the witnessed commitment.
- [Local reference profile and tests](seer/README.md), adapted from [Seer Proof witnessing](https://github.com/tradeseer/seer-proof/blob/5ad2b4e4dff0900e6512ee3c37ba887408ff66ec/docs/witnessing.md).

## Privacy properties

Intended properties, to be validated during the spec review and the devnet proof of concept:

- Each payout lands on its own one-time stealth address.
- A verifier of "paid X for job Y" does not learn the stealth address.
- A verifier does not learn the rest of the agent's balance or its other payments.
- The agent keeps control over what is disclosed and to whom.
- Outside observers cannot trivially link separate payouts to the same agent from on-chain data alone.

The auditor receives no viewing key, spending key, derived private key or commitment salt. The agent uses a separate per-job signing key for consent.

The local model trusts the witnesses with the payment mapping. The presentation omits the destination and transaction identifiers. Distinctive amounts or timing may still reveal a match on a public chain. The receipt covers one registered payout, with no claim about the completeness of a ledger.

## Non-goals

- Hiding that a transaction happened or hiding transaction amounts on-chain beyond what the underlying stealth payment scheme provides.
- Protecting against network level metadata such as IP addresses or request timing.
- A production deployment, custody service or user-facing product.
- Changes to the ERC-5564 or ERC-8441 specifications.
- Compliance or regulatory attestations.

## Open questions for the devnet

1. How will the payer share the commitment opening privately and authenticate registration before settlement?
2. Which devnet, test asset, announcer and finality policy should both adapters pin?
3. Can the ERC-8441 scanner supply the matching log and destination for the [reference fixture](seer/receipt.test.mjs) without exporting any keys?
4. Which license and contribution process should the shared repo use once Seer collaborators join?

## Next steps

1. Review the reference profile together and match the scan-side test.
2. Once agreed, connect the two sides on a devnet.
