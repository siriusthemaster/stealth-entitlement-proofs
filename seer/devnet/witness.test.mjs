import { test } from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AbiCoder, id, toQuantity, zeroPadValue } from 'ethers'
import { commit, disclose, identity } from '../receipt.mjs'
import { readEvidence, rpcReader } from './rpc.mjs'
import { openVerifier, openWitness } from './witness.mjs'

const key = () => generateKeyPairSync('ed25519').privateKey
const hash = n => '0x' + n.toString(16).padStart(64, '0')
const address = n => '0x' + n.repeat(40)
const topic = a => zeroPadValue(a, 32)
const encode = (types, args) => AbiCoder.defaultAbiCoder().encode(types, args)
const salt = 'aa'.repeat(32)
const dest = { schemeId: 3, stealthAddress: address('b'), ephemeralPublicKey: '0x' + '99'.repeat(1121), metadata: '0x68' }

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'witness-'))
  const handles = new Set()
  const keep = obj => {
    const close = obj.close
    handles.add(obj)
    obj.close = () => { if (handles.delete(obj)) close() }
    return obj
  }
  t.after(() => {
    for (const handle of handles) handle.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const deployment = { chain: 31337, genesis: hash(500), asset: address('a'), announcer: address('c') }
  const keys = Array.from({ length: 4 }, key)
  const policy = { roster: keys.map(identity), announcer: deployment.announcer }
  const agent = key()
  const terms = { job: 'dd'.repeat(32), agent: identity(agent), amount: '17',
    chain: deployment.chain, payer: address('f'), asset: deployment.asset }
  const commitment = commit(terms, dest, salt)
  const state = { chain: '0x7a69', latest: 10, finalized: 14, hashes: {}, calls: [], records: new Map() }
  function add(tx, height, index, payment) {
    const txHash = hash(tx)
    const common = { transactionHash: txHash, blockNumber: toQuantity(height), blockHash: hash(500 + height) }
    const log = { ...common, logIndex: toQuantity(index), removed: false, ...(payment ? {
      address: deployment.asset, topics: [id('Transfer(address,address,uint256)'), topic(terms.payer), topic(dest.stealthAddress)],
      data: hash(17)
    } : {
      address: deployment.announcer, topics: [id('Announcement(uint256,address,address,bytes,bytes)'),
        hash(3), topic(dest.stealthAddress), topic(terms.payer)],
      data: encode(['bytes', 'bytes'], [dest.ephemeralPublicKey, dest.metadata])
    }) }
    if (!state.records.has(txHash)) state.records.set(txHash, { ...common, status: '0x1', logs: [] })
    state.records.get(txHash).logs.push(log)
    return { txHash, logIndex: index }
  }
  const ref = { transfer: add(1, 11, 5, true), announcement: add(2, 12, 3, false) }
  const rpc = async (method, params) => {
    state.calls.push([method, params])
    const [arg] = params
    if (method === 'eth_chainId') return state.chain
    if (method === 'eth_getTransactionReceipt') return structuredClone(state.records.get(arg) ?? null)
    assert.equal(method, 'eth_getBlockByNumber')
    const h = arg.startsWith('0x') ? Number(arg) : state[arg]
    return h === null ? null : { number: toQuantity(h), hash: state.hashes[h] ?? hash(500 + h) }
  }
  const voter = (i = 0, file = i) => keep(openWitness({ file: join(dir, file + '.sqlite'),
    key: keys[i], rpc, policy, deployment }))
  const verifier = () => keep(openVerifier({ file: join(dir, 'verifier.sqlite'), policy }))
  return { state, rpc, deployment, agent, policy, terms, commitment, ref, add, voter, verifier }
}

test('quorum, private presentation, retry and durable one-use challenge', async t => {
  const { voter, verifier, terms, commitment, ref, rpc, deployment, agent, policy, state } = fixture(t)
  const votes = []
  for (let i = 0; i < 4; i++) {
    const w = voter(i)
    await w.register(terms, commitment)
    votes.push(await w.observe(terms, commitment, ref, salt))
    w.close()
  }
  state.latest = 15
  const w = voter()
  assert.deepEqual(await w.register(terms, commitment), { height: 10, hash: hash(510) })
  assert.deepEqual(await w.observe(terms, commitment, ref, salt), votes[0])
  assert.throws(() => voter(1, 0), /JOURNAL_SCOPE/)
  const evidence = await readEvidence(rpc, deployment, ref, salt)
  const request = { audience: 'auditor.test', nonce: 'ee'.repeat(32) }
  const proof = disclose(agent, policy, terms, commitment, evidence, dest.stealthAddress, votes.slice(0, 3), request)
  const v = verifier()
  assert.throws(() => v.verify(terms, commitment, request, { ...proof, signature: '00'.repeat(64) }), /BAD_SIGNATURE/)
  assert.equal(v.verify(terms, commitment, request, proof), 'PAID')
  v.close()
  assert.throws(() => verifier().verify(terms, commitment, request, proof), /REPLAY/)
  for (const secret of [salt, dest.stealthAddress, dest.ephemeralPublicKey, terms.job, commitment])
    assert(!JSON.stringify(state.calls).includes(secret))
  for (const secret of [salt, dest.stealthAddress, dest.ephemeralPublicKey, hash(1), hash(2)])
    assert(!JSON.stringify(proof).includes(secret))
})

test('commitment pinned before settlement and never replaced', async t => {
  const { voter, terms, commitment, ref, state } = fixture(t)
  const w = voter()
  await assert.rejects(w.observe(terms, commitment, ref, salt), /REGISTRATION/)
  state.latest = 11
  await w.register(terms, commitment)
  await assert.rejects(w.register(terms, '00'.repeat(32)), /REGISTRATION_CONFLICT/)
  await assert.rejects(w.observe(terms, commitment, ref, salt), /RECEIPT/)
})

test('atomic log reservations survive restart and roll back together on conflict', async t => {
  const { voter, terms, commitment, ref, add } = fixture(t)
  const second = { ...terms, job: '77'.repeat(32) }
  const other = commit(second, dest, salt)
  const fresh = { transfer: add(3, 13, 1, true), announcement: add(3, 13, 2, false) }
  const first = voter()
  await first.register(terms, commitment)
  await first.register(second, other)
  await first.observe(terms, commitment, ref, salt)
  first.close()
  const w = voter()
  await assert.rejects(w.observe(terms, commitment, fresh, salt), /CONFLICT/)
  for (const field of ['transfer', 'announcement'])
    await assert.rejects(w.observe(second, other, { ...fresh, [field]: ref[field] }, salt), /REUSED_LOG/)
  await w.observe(second, other, fresh, salt)
})

test('concurrent observers can only attribute a transfer once', async t => {
  const { voter, terms, commitment, ref } = fixture(t)
  const other = { ...terms, job: '11'.repeat(32) }
  const second = commit(other, dest, salt)
  const a = voter(), b = voter()
  await a.register(terms, commitment)
  await b.register(other, second)
  const out = await Promise.allSettled([a.observe(terms, commitment, ref, salt), b.observe(other, second, ref, salt)])
  assert.equal(out.filter(x => x.status === 'fulfilled').length, 1)
  assert.match(out.find(x => x.status === 'rejected').reason.message, /REUSED_LOG/)
})

for (const [label, expected, mutate] of [
  ['wrong chain', /CHAIN/, s => { s.chain = '0x1' }],
  ['wrong genesis', /GENESIS/, s => { s.hashes[0] = hash(22) }],
  ['no finality tag', /FINALITY_UNAVAILABLE/, s => { s.finalized = null }],
  ['pending despite caller flag', /PENDING_FINALITY/, (s,r) => { s.finalized = 11; r.finalized = true }],
  ['registration reorg', /REORG/, s => { s.hashes[10] = hash(1) }],
  ['transfer reorg', /REORG/, s => { s.hashes[11] = hash(2) }],
  ['announcement reorg', /REORG/, s => { s.hashes[12] = hash(3) }],
  ['announcement without payment', /RECEIPT/, s => s.records.delete(hash(1))],
  ['failed transaction', /RECEIPT/, s => { s.records.get(hash(1)).status = '0x0' }],
  ['wrong block-global index', /LOG_INDEX/, (s,r) => { r.transfer.logIndex = 0 }],
  ['removed event', /LOG_ORIGIN/, (s,r,p) => { p.removed = true }],
  ['different token', /LOG_ORIGIN/, (s,r,p) => { p.address = address('d') }],
  ['different announcer', /LOG_ORIGIN/, (s,r,p,a) => { a.address = address('d') }],
  ['wrong scheme', /SCHEME_3/, (s,r,p,a) => { a.topics[1] = hash(1) }],
  ['short ephemeral key', /SCHEME_3/, (s,r,p,a) => { a.data = encode(['bytes','bytes'], ['0x12','0x68']) }],
  ['trailing log bytes', /LOG_ENCODING/, (s,r,p) => { p.data += '00' }],
  ['wrong amount', /TRANSFER/, (s,r,p) => { p.data = hash(18) }],
  ['wrong payer', /TRANSFER/, (s,r,p) => { p.topics[1] = topic(address('e')) }],
  ['different destinations', /TRANSFER/, (s,r,p) => { p.topics[2] = topic(address('d')) }],
  ['both logs redirected', /ANNOUNCEMENT/, (s,r,p,a) => { p.topics[2] = a.topics[2] = topic(address('d')) }]
]) test('rejects ' + label, async t => {
  const { voter, terms, commitment, ref, state } = fixture(t)
  const w = voter()
  await w.register(terms, commitment)
  mutate(state, ref, state.records.get(hash(1)).logs[0], state.records.get(hash(2)).logs[0])
  await assert.rejects(w.observe(terms, commitment, ref, salt), expected)
})

test('RPC transport refuses insecure remote connections and write methods', async () => {
  assert.throws(() => rpcReader('http://example.org'), /RPC_URL/)
  await assert.rejects(rpcReader('http://127.0.0.1')('eth_sendTransaction', []), /RPC_METHOD/)
})
