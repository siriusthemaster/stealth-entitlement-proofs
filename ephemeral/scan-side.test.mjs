// Matching scan side test for #1. Real ERC-8441 scheme 3 keys, derivation and scan.
import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { generateRandomKeys, generateStealthAddress, createScanner, scanAnnouncement } from '@ephmoney/stealth-receive/pq'
import { commit, disclose, identity, verifier, witness } from '../seer/receipt.mjs'
import { destinationOf, matchedAddressOf, lower } from './adapter.mjs'

const rnd = () => randomBytes(32).toString('hex')
const addr = () => '0x' + rnd().slice(0, 40)
const key = () => generateKeyPairSync('ed25519').privateKey

function setup() {
  const recipient = generateRandomKeys()
  const scanner = createScanner(recipient.trackingKey, recipient.metaAddress.slice(0, 33))
  const payment = generateStealthAddress(recipient.metaAddress)
  const destination = destinationOf(payment)
  const agent = key()
  const keys = Array.from({ length: 4 }, key)
  const policy = { roster: keys.map(identity), announcer: addr() }
  const terms = { job: rnd(), chain: 31337, asset: addr(), payer: addr(), amount: '50000000', agent: identity(agent) }
  const salt = rnd()
  const commitment = commit(terms, destination, salt)
  const ev = { chain: terms.chain, status: 1, finalized: true, blockNumber: 12, logIndex: 0 }
  const transfer = { ...ev, event: 'Transfer', emitter: terms.asset, txHash: '0x' + rnd(), from: terms.payer,
    to: destination.stealthAddress, amount: terms.amount }
  const announcement = { ...ev, ...destination, event: 'Announcement', emitter: policy.announcer,
    txHash: '0x' + rnd(), blockNumber: 13 }
  const evidence = { transfer, announcement, salt }
  const witnesses = keys.map(k => witness(k, policy, { head: () => 10, resolve: () => evidence }))
  witnesses.forEach(w => w.register(terms, commitment))
  const scan = () => matchedAddressOf(scanner, announcement, scanAnnouncement)
  const request = { audience: 'audit.local', nonce: rnd() }
  const verify = verifier(policy)
  return { payment, destination, agent, policy, terms, commitment, evidence, transfer, announcement, witnesses, scan, request, verify }
}

const otherAddress = () => lower(generateStealthAddress(generateRandomKeys().metaAddress).stealthAddress)

test('the sdk returns a checksummed address and the adapter lowercases it', () => {
  const f = setup()
  assert.match(f.destination.stealthAddress, /^0x[0-9a-f]{40}$/)
  assert.equal(f.destination.stealthAddress, f.payment.stealthAddress.toLowerCase())
  assert.equal(f.payment.ephemeralPubKey.length, 1121)
  assert.equal(f.destination.ephemeralPublicKey.length, 2 + 2 * 1121)
})

test('scheme 3 scan supplies the matched address and the disclosure verifies', () => {
  const f = setup()
  const matched = f.scan()
  assert.equal(matched, f.destination.stealthAddress)
  const votes = f.witnesses.slice(0, 3).map(w => w.observe(f.terms.job, 'r'))
  const p = disclose(f.agent, f.policy, f.terms, f.commitment, f.evidence, matched, votes, f.request)
  assert.equal(f.verify(f.terms, f.commitment, f.request, p), 'PAID')
  assert.ok(!JSON.stringify(p).includes(matched))
})

test('both logs redirected to the same wrong address: commitment fails and scan finds nothing', () => {
  const f = setup()
  const other = otherAddress()
  f.transfer.to = other
  f.announcement.stealthAddress = other
  assert.throws(() => f.witnesses[0].observe(f.terms.job, 'r'), /ANNOUNCEMENT/)
  assert.equal(f.scan(), null)
})

test('redirected announcement keeping the real transfer fails, and a failed scan gives no matched address', () => {
  const f = setup()
  f.announcement.stealthAddress = otherAddress()
  assert.throws(() => f.witnesses[0].observe(f.terms.job, 'r'), /TRANSFER/)
  assert.equal(f.scan(), null)
  assert.throws(() => disclose(f.agent, f.policy, f.terms, f.commitment, f.evidence, f.scan(), [], f.request))
})

test('an announcement for another recipient is not matched', () => {
  const f = setup()
  const stranger = generateRandomKeys()
  const foreign = destinationOf(generateStealthAddress(stranger.metaAddress))
  assert.equal(f.scan(), f.destination.stealthAddress)
  f.announcement.ephemeralPublicKey = foreign.ephemeralPublicKey
  f.announcement.metadata = foreign.metadata
  f.announcement.stealthAddress = foreign.stealthAddress
  assert.equal(f.scan(), null)
})
