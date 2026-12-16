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

1. **Derive**: the payer takes the agent's stealth meta-address and derives a one-time stealth address, together with the ephemeral public key and view tag used for scanning.
2. **Pay**: the payer transfers the payout for job Y to that stealth address.
3. **Announce**: the payer (or a relayer acting for it) emits an ERC-5564 announcement with the stealth address, the ephemeral public key and metadata.
4. **Witness**: a commitment to the entitlement payment (binding the job, the amount and the stealth payment) is witnessed by Seer Proof. The exact commitment format, inputs and witnessing method are TBD from Seer docs.
5. **Scan**: the agent scans announcements with its viewing key, detects the payment meant for it and derives the stealth private key to control the funds.
6. **Selective disclosure**: the agent, or an auditor acting with the agent's consent, produces a disclosure of the statement "paid X for job Y" backed by the witnessed commitment, without revealing the stealth address or the agent's other payments and balance. The disclosure mechanism is TBD from Seer docs.
7. **Verify**: the verifier checks the disclosure against the witnessed commitment and accepts or rejects the statement. The verification method is TBD from Seer docs.

## What each side provides

**ephemeral**

- Stealth address derivation from a meta-address, payment metadata and announcement generation.
- Scanning of announcements and recovery of stealth keys.
- Reference code: [siriusthemaster/erc8441-ts](https://github.com/siriusthemaster/erc8441-ts) and [siriusthemaster/stealth-receive](https://github.com/siriusthemaster/stealth-receive). Lifecycle material: [siriusthemaster/erc8441-hegota-lifecycle](https://github.com/siriusthemaster/erc8441-hegota-lifecycle).
- Input on how ERC-8441 receiving fits the flow.

**Seer**

- Witnessing of the entitlement commitment through Seer Proof.
- Selective disclosure and verification of statements about the witnessed commitment.
- Seer Proof docs, interfaces and any devnet or test environment: TBD from Seer docs.

## Privacy properties

Intended properties, to be validated during the spec review and the devnet proof of concept:

- Each payout lands on its own one-time stealth address.
- A verifier of "paid X for job Y" does not learn the stealth address.
- A verifier does not learn the rest of the agent's balance or its other payments.
- The agent keeps control over what is disclosed and to whom.
- Outside observers cannot trivially link separate payouts to the same agent from on-chain data alone.

## Non-goals

- Hiding that a transaction happened or hiding transaction amounts on-chain beyond what the underlying stealth payment scheme provides.
- Protecting against network level metadata such as IP addresses or request timing.
- A production deployment, custody service or user-facing product.
- Changes to the ERC-5564 or ERC-8441 specifications.
- Compliance or regulatory attestations.

## Open questions

1. What exactly does the commitment contain (job id, amount, asset, stealth address, announcement data), and who computes it?
2. Who submits the commitment for witnessing: the payer, the agent or a relayer?
3. How does Seer Proof bind a witnessed commitment to an actual on-chain stealth payment, so a commitment cannot be witnessed for a payment that never happened?
4. What does a selective disclosure look like for a verifier, and what does the verifier need to check it? TBD from Seer docs.
5. Is the viewing key or any derived secret shared with an auditor, and if so, how is that scoped?
6. Should the design stay on classic ERC-5564 keys, or also cover ERC-8441 post-quantum receiving from the start?
7. Which devnet should the proof of concept target?
8. Which license and contribution process should the shared repo use once Seer collaborators join?

## Next steps

1. Seer shares the Seer Proof docs or API for witnessing a commitment, and the GitHub handles to add as collaborators.
2. ephemeral and Seer review this spec together and resolve the open questions in GitHub issues.
3. After the spec is agreed, build a devnet proof of concept of the full flow, from derivation and payment through witnessing, disclosure and verification.
