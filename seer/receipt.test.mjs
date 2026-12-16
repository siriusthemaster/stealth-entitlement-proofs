import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { commit, disclose, identity, verifier, witness } from './receipt.mjs'

const random = () => randomBytes(32).toString('hex')
const addr = () => '0x' + random().slice(0, 40)
const key = () => generateKeyPairSync('ed25519').privateKey

function fixture() {
  const agent = key()
  const keys = Array.from({ length: 4 }, key)
  const policy = { roster: keys.map(identity), announcer: addr() }
  const terms = { job: random(), chain: 31337, asset: addr(), payer: addr(),
    amount: '50000000', agent: identity(agent) }
  // Opaque test bytes stand in for the ERC-8441 adapter. No stealth derivation here.
  const destination = { schemeId: 3, stealthAddress: addr(),
    ephemeralPublicKey: '0x' + random(), metadata: '0xabcd' }
  const salt = random()
  const commitment = commit(terms, destination, salt)
  const event = { chain: terms.chain, status: 1, finalized: true, blockNumber: 12, logIndex: 0 }
  const transfer = { ...event, event: 'Transfer', emitter: terms.asset, txHash: '0x' + random(),
    from: terms.payer, to: destination.stealthAddress, amount: terms.amount }
  const announcement = { ...event, ...destination, event: 'Announcement',
    emitter: policy.announcer, txHash: '0x' + random(), blockNumber: 13 }
  const evidence = { transfer, announcement, salt }
  const reader = { head: () => 10, resolve: () => evidence }
  const freshWitnesses = () => keys.map(k => witness(k, policy, reader))
  const witnesses = freshWitnesses()
  for (const w of witnesses) w.register(terms, commitment)
  const request = { audience: 'audit.local', nonce: random() }
  const verify = verifier(policy)
  const vote = w => w.observe(terms.job, 'fixture')
  const present = (match = destination.stealthAddress, n = 3) =>
    disclose(agent, policy, terms, commitment, evidence, match, witnesses.slice(0, n).map(vote), request)
  const audit = p => verify(terms, commitment, request, p)
  return { agent, policy, witnesses, terms, commitment, transfer, announcement, evidence,
    vote, present, audit, verify, request, reader, freshWitnesses }
}

test('disclosure verifies against the expected job without private fields', () => {
  const f = fixture()
  const proof = JSON.parse(JSON.stringify(f.present()))
  assert.deepEqual(Object.keys(proof).sort(), ['settlement', 'signature', 'votes'])
  for (const secret of [f.transfer.to, f.transfer.txHash, f.announcement.txHash,
    f.announcement.ephemeralPublicKey, f.announcement.metadata, f.evidence.salt]) {
    assert.ok(!JSON.stringify(proof).includes(secret))
  }
  assert.equal(f.audit(proof), 'PAID')
  assert.throws(() => f.audit(proof), /REPLAY/)
})

test('batched payment and announcement with different log indices, all four voters', () => {
  const f = fixture()
  Object.assign(f.announcement, { txHash: f.transfer.txHash, blockNumber: 12, logIndex: 1 })
  assert.equal(f.audit(f.present(undefined, 4)), 'PAID')
})

for (const [name, change, error] of [
  ['announcement without payment', f => delete f.evidence.transfer, /RECEIPT/],
  ['missing announcement', f => delete f.evidence.announcement, /RECEIPT/],
  ['wrong beneficiary', f => { f.transfer.to = addr() }, /TRANSFER/],
  ['both events redirected', f => { f.transfer.to = f.announcement.stealthAddress = addr() }, /ANNOUNCEMENT/],
  ['wrong amount', f => { f.transfer.amount = '49999999' }, /TRANSFER/],
  ['wrong token', f => { f.transfer.emitter = addr() }, /TRANSFER/],
  ['wrong payer', f => { f.transfer.from = addr() }, /TRANSFER/],
  ['wrong chain', f => { f.transfer.chain = 1 }, /RECEIPT/],
  ['reverted transfer', f => { f.transfer.status = 0 }, /RECEIPT/],
  ['pending transfer', f => { f.transfer.finalized = false }, /RECEIPT/],
  ['payment before registration', f => { f.transfer.blockNumber = 9 }, /RECEIPT/],
  ['same registration block', f => { f.transfer.blockNumber = 10 }, /RECEIPT/],
  ['wrong announcer', f => { f.announcement.emitter = addr() }, /ANNOUNCEMENT/],
  ['reverted announcement', f => { f.announcement.status = 0 }, /RECEIPT/],
  ['unfinalized announcement', f => { f.announcement.finalized = false }, /RECEIPT/],
  ['other scheme', f => { f.announcement.schemeId = 1 }, /SCHEME/],
  ['changed ephemeral key', f => { f.announcement.ephemeralPublicKey = '0x01' }, /ANNOUNCEMENT/],
  ['changed metadata', f => { f.announcement.metadata = '0xbeef' }, /ANNOUNCEMENT/],
  ['changed salt', f => { f.evidence.salt = random() }, /ANNOUNCEMENT/],
  ['same log twice', f => { f.announcement.txHash = f.transfer.txHash }, /SAME_LOG/],
  ['noncanonical index', f => { f.transfer.logIndex = '0' }, /INDEX/]
]) test(name, () => {
  const f = fixture()
  change(f)
  assert.throws(() => f.vote(f.witnesses[0]), error)
})

test('the agent requires a successful matching scan even with a quorum', () => {
  const f = fixture()
  assert.throws(() => f.present(null), /SCAN/)
  assert.throws(() => f.present(addr()), /SCAN/)
})

test('registration is immutable and required before observing', () => {
  const f = fixture()
  const w = f.witnesses[0]
  assert.throws(() => w.register(f.terms, random()), /DUPLICATE_JOB/)
  assert.throws(() => w.observe(random(), 'fixture'), /UNREGISTERED/)
  f.terms.amount = '1'
  f.transfer.amount = '1'
  assert.throws(() => f.vote(w), /TRANSFER/)
})

test('one transfer cannot pay another registered job, even with another announcement', () => {
  const f = fixture()
  const w = f.witnesses[0]
  const other = { ...f.terms, job: random() }
  w.register(other, commit(other, f.announcement, f.evidence.salt))
  f.vote(w)
  f.announcement.txHash = '0x' + random()
  assert.throws(() => w.observe(other.job, 'fixture'), /REUSED_LOG/)
})

test('different jobs produce distinct settlement digests even after journal loss', () => {
  const f = fixture()
  const original = f.present()
  // Keep the roster, agent, destination, logs and salt fixed. Only the job changes.
  const terms = { ...f.terms, job: random() }
  const commitment = commit(terms, f.announcement, f.evidence.salt)
  const votes = f.freshWitnesses().slice(0, 3).map(w => {
    w.register(terms, commitment)
    return w.observe(terms.job, 'fixture')
  })
  const request = { ...f.request, nonce: random() }
  const other = disclose(f.agent, f.policy, terms, commitment, f.evidence,
    f.transfer.to, votes, request)
  assert.equal(f.audit(original), 'PAID')
  assert.equal(f.verify(terms, commitment, request, other), 'PAID')
  assert.notEqual(other.settlement, original.settlement)
})

test('an identical retry succeeds, a second settlement conflicts', () => {
  const f = fixture()
  const w = f.witnesses[0]
  assert.deepEqual(f.vote(w), f.vote(w))
  f.transfer.txHash = '0x' + random()
  assert.throws(() => f.vote(w), /CONFLICT/)
})

for (const [name, change, error] of [
  ['changed expected job', f => { f.terms.job = random() }, /BAD_SIGNATURE/],
  ['changed amount', f => { f.terms.amount = '1' }, /BAD_SIGNATURE/],
  ['invalid amount', f => { f.terms.amount = '0' }, /AMOUNT/],
  ['duplicate signer', (_, p) => { p.votes[2] = p.votes[0] }, /ROSTER/],
  ['only two signers', (_, p) => p.votes.pop(), /QUORUM/],
  ['foreign signer', (_, p) => { p.votes[1].pub = identity(key()) }, /ROSTER/],
  ['changed settlement', (_, p) => { p.settlement = random() }, /BAD_SIGNATURE/],
  ['forged witness', (_, p) => { p.votes[0].sig = '00'.repeat(64) }, /BAD_SIGNATURE/],
  ['forged consent', (_, p) => { p.signature = '00'.repeat(64) }, /BAD_SIGNATURE/],
  ['another auditor', f => { f.request.audience = 'another.local' }, /BAD_SIGNATURE/],
  ['another challenge', f => { f.request.nonce = random() }, /BAD_SIGNATURE/],
  ['extra private data', (f, p) => { p.address = f.transfer.to }, /FIELDS/]
]) test(name, () => {
  const f = fixture()
  const proof = f.present()
  change(f, proof)
  assert.throws(() => f.audit(proof), error)
})

test('wrong registration fails without consuming the challenge', () => {
  const f = fixture()
  const proof = f.present()
  assert.throws(() => f.verify(f.terms, random(), f.request, proof), /BAD_SIGNATURE/)
  assert.equal(f.audit(proof), 'PAID')
})
