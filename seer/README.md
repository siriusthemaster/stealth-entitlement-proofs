# Witnessing one payout

Run `node --test seer/receipt.test.mjs` from the repository root with Node.js 22.14 or later. No dependencies, network, wallet or funds are required.

The [reference model](receipt.mjs) checks one exact ERC-20 transfer against a job registered before payment. [The fixture](receipt.test.mjs) generates temporary Ed25519 keys and supplies synthetic logs and scan results. The ERC-8441 bytes are placeholders for Ephemeral's adapter. No live chain or stealth cryptography runs here.

## Interface for the matching test

1. Agree on `terms = { job, chain, asset, payer, amount, agent }`. Use a unique 32-byte job ID, numeric chain ID, token contract, payer address, positive decimal string in base units and fresh Ed25519 public key for the agent. Pin `policy = { announcer, roster }` with one global roster of four distinct witness public keys across jobs. Authenticate both inputs independently of the presentation.
2. After derivation, the payer computes `commit(terms, destination, salt)` with a fresh secret 32-byte salt. The destination fields are `schemeId: 3`, `stealthAddress`, `ephemeralPublicKey` and `metadata`. Pin the digest privately before paying. Share the opening privately with witnesses and the agent. The auditor needs only the digest alongside the expected terms and policy.
3. **Step 4.** Each `witness(key, policy, reader)` first calls `register(terms, commitment)` before payment. It records its current chain head. After payment, anyone can relay a reference to `observe(job, reference)`. Each witness resolves it independently and votes only after both events pass inspection. Identical retries return the same vote. A second settlement for the job or reusing either log for another job fails within that witness's journal.
4. **Step 6.** The agent calls `disclose(key, policy, terms, commitment, evidence, matchedAddress, votes, request)`. Supply the address only from a successful local scan of the same announcement. Keep viewing and spending secrets inside Ephemeral. Only the witnesses check that both logs follow their respective registration heights. The agent checks the opening and quorum, then signs for `request = { audience, nonce }` with its job key. The verifier chooses an audience string and a fresh random 32-byte nonce. A delegate can forward the resulting presentation.
5. **Step 7.** Retain one `verify = verifier(policy)` instance. Call `verify(terms, commitment, request, presentation)` with the verifier's own inputs. It returns `PAID` or throws. Only successful checks consume the nonce. The presentation has exactly `{ settlement, votes, signature }`. It is linkable if presented again for the same payment.

Use lowercase hex throughout. Addresses (20 bytes), transaction hashes (32 bytes), ephemeral key bytes and metadata carry a `0x` prefix. Other hex fields have no prefix. Node signing keys are Ed25519 private KeyObjects.

## Boundary with Ephemeral

The trusted test reader supplies `head(chain)` and `resolve(chain, reference)`. The latter returns `{ transfer, announcement, salt }`. The chain adapter must source logs and finality independently of the submitter. The salt comes from the private opening. Use the same opening across the witnesses and the scan. Anyone who obtains it may be able to link the payout.

| Normalized record | Fields |
| --- | --- |
| Both logs | `chain, blockNumber, txHash, logIndex, status: 1, finalized: true, emitter, event` |
| Transfer | Token emitter, event `Transfer`, `from, to, amount` |
| Announcement | Pinned announcer, event `Announcement`, all four destination fields |

Use canonical log indices and safe integer heights strictly after registration. Separate transactions and distinct logs in one transaction are both supported. Never infer payment from announcement metadata. Only a trusted conventional test token with exact transfer semantics is in scope. As a joint negative test, keep the amount constant and redirect both logs to another address. The pre-payment commitment must fail.

## What the verifier trusts

The [Seer Proof codec](https://github.com/tradeseer/seer-proof/blob/5ad2b4e4dff0900e6512ee3c37ba887408ff66ec/src/encoding.mjs) is copied under its [MIT license](LICENSE). The new profile uses its canonical JSON, SHA-256 and Ed25519 framing with separate `entitlement/v1/` tags. Witnesses sign the policy digest, terms digest, destination commitment and salted settlement digest together. The agent signs that same body plus the audience and nonce.

The settlement digest includes the terms digest (including the job ID), both log locators and the private salt. This separates different jobs even if the same logs and salt are reused after a reset. Preventing double attribution still requires durable journals.

Each vote exposes a witness public key. Use a single roster across jobs to avoid identifying a job by a dedicated roster. A distinctive subset of signers can still correlate presentations.

Three signatures from a fixed roster of four give intersecting quorums with at least one honest witness if at most one equivocates and state survives. The verifier relies on that quorum for settlement and the agent for the scan. Witnesses see the mapping. Proving stealth derivation in zero knowledge remains outside this model. A public amount can still identify a transfer.

All four signers run locally. Authenticated registration, key provisioning, real chain readers, independent operations and durable state are assumptions. Restarting clears the journals and nonce cache. The existing paper-trade worker is unchanged.
