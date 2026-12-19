# Seer devnet adapter

Local research code for steps 4, 6 and 7 of the [draft spec](../../SPEC.md).
The [reference profile](../README.md) defines the signed messages and input formats.
This directory adds a read-only EVM receipt reader and durable SQLite journals.
Node.js 22.14 or newer is required. Node 22.14 marks SQLite experimental.

**Hegota handoff.** This profile requires an ERC-20 `Transfer` and an ERC-5564
scheme 3 `Announcement`. A native ETH payment has no ERC-20 log. For a first
joint run with this adapter, agree on a test token and commit to the exact
metadata bytes that the announcer will emit. Native ETH needs a separate
settlement profile.

## Run offline tests

From this directory, install the locked dependencies once. Tests use synthetic JSON-RPC responses and temporary databases.

```sh
npm ci --ignore-scripts
npm test
```

## Handoff for one payout

1. Agree on a test chain, genesis hash, conventional ERC-20 test token, ERC-5564 announcer and a single roster of four witness public keys. Each witness selects its own trusted RPC with a working `finalized` block tag. Use HTTPS or loopback HTTP. Keep a separate private, durable directory for each operator.
2. Agree on the [terms and agent key](../README.md). Ephemeral derives the scheme 3 destination and the payer calls `commit(terms, destination, salt)` with a fresh 32-byte random salt. Authenticate the terms and digest privately with the witnesses, agent and verifier. Share the opening privately with the witnesses and agent. Never publish keys or the opening.
3. Each witness registers before payment and returns its local head. For this demo, wait for all four acknowledgements before sending either transaction. Each event must land strictly above each participating witness's recorded head.
4. Ephemeral pays and announces. Privately share both transaction hashes and their block-global log indices. Distinct indices within a single transaction also work. The witnesses fetch receipts directly, check canonical hashes against their RPC and only release a vote after finality and durable journal commit.
5. The agent scans the normalized announcement locally with Ephemeral. On a match, the agent signs for the verifier's own fresh challenge. Only the presentation goes back to the verifier, which already knows the expected terms, commitment, roster and challenge.

The inputs below span three separate processes. The caller supplies authenticated inputs, private paths and local keys. Registration acknowledgements travel over an authenticated channel outside this library.

```js
import { openWitness, openVerifier } from './witness.mjs'
import { rpcReader, readEvidence } from './rpc.mjs'
import { disclose } from '../receipt.mjs'
import { matchedAddressOf } from '../../ephemeral/adapter.mjs'
import { scanAnnouncement } from '@ephmoney/stealth-receive/pq'

const deployment = { chain, genesis, asset, announcer }
const policy = { roster, announcer }
const w = openWitness({ file: witnessPath, key: witnessKey, rpc: rpcReader(witnessUrl), policy, deployment })
const ack = await w.register(terms, commitment)

// After payment. Use lowercase 0x-prefixed hashes and numeric indices.
const ref = {
  transfer: { txHash: paymentHash, logIndex: transferIndex },
  announcement: { txHash: announcementHash, logIndex: announcementIndex }
}
const vote = await w.observe(terms, commitment, ref, salt)
w.close()

// Agent process. Collect at least three distinct valid votes for one settlement.
const evidence = await readEvidence(rpcReader(agentUrl), deployment, ref, salt)
const matched = matchedAddressOf(scanner, evidence.announcement, scanAnnouncement)
const proof = disclose(jobKey, policy, terms, commitment, evidence, matched, votes, request)

// Verifier process. Pin the inputs independently of the presentation.
const v = openVerifier({ file: verifierPath, policy })
try { v.verify(terms, commitment, request, proof) } finally { v.close() }
```

Retry `PENDING_FINALITY` later. Stop on missing finality support or a changed canonical hash. An identical job retry is idempotent. A changed commitment, reuse of either log across jobs, or a second settlement for one job fails. Keep the same files across restarts. Deleting, rolling back or forking a journal defeats its replay protection.

## Optional joint Anvil demo

Run only in an isolated checkout containing both the Seer code and Ephemeral's scan adapter from PR #2. The demo requires the root SDK dependency, a disposable Anvil (tested with 1.7.1) and a test-only Solidity compiler. From the repository root, start a fresh chain in one terminal.

```sh
anvil --host 127.0.0.1 --port 18575 --chain-id 31337 --silent
```

In another terminal, run the following from the root.

```sh
npm ci --ignore-scripts
npm ci --prefix seer/devnet --ignore-scripts
npm install --prefix seer/devnet/smoke --no-save --package-lock=false --ignore-scripts solc@0.8.30
node seer/devnet/smoke/anvil.mjs
```

The smoke test deploys two minimal fixture contracts, transfers test units, emits an announcement, mines blocks, runs the real scheme 3 scan and verifies a three-signature presentation. It reopens the databases and checks replay and double attribution. Stop the disposable Anvil instance afterwards.

## Trust boundaries

- One local Anvil simulates all four witnesses and finality. A shared devnet still needs independently operated readers, authenticated registration, private transport and key management.
- The RPC supplies canonical chain state. This adapter does no consensus verification. Only use a known test token with exact transfer semantics. Event logs alone cannot establish the behavior of arbitrary contracts.
- Witnesses see the mapping. An RPC can correlate receipt lookups. The presentation omits the address and transaction identifiers, but timing and amount can still identify a payment. The agent attests to its local scan.
- Success concerns one registered entitlement. It makes no claim about ledger completeness, and no zero-knowledge proof is generated.
