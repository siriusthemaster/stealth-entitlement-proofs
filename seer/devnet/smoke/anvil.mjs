// Optional joint smoke test. Requires the Ephemeral scan adapter from PR #2.
// Only ever target a fresh, disposable loopback Anvil instance.
import assert from 'node:assert/strict'
import { randomBytes, generateKeyPairSync } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { JsonRpcProvider, ContractFactory } from 'ethers'
import solc from 'solc'
import { generateRandomKeys, generateStealthAddress, createScanner, scanAnnouncement } from '@ephmoney/stealth-receive/pq'
import { destinationOf, matchedAddressOf } from '../../../ephemeral/adapter.mjs'
import { commit, identity, disclose } from '../../receipt.mjs'
import { openWitness, openVerifier } from '../witness.mjs'
import { block, readEvidence, rpcReader } from '../rpc.mjs'

const source = `pragma solidity ^0.8.30;
contract Token {
  event Transfer(address indexed from, address indexed to, uint256 value);
  mapping(address => uint256) public balanceOf;
  constructor() { balanceOf[msg.sender] = 1000000000; }
  function transfer(address to, uint256 amount) external returns (bool) {
    balanceOf[msg.sender] -= amount;
    balanceOf[to] += amount;
    emit Transfer(msg.sender, to, amount);
    return true;
  }
}
contract Announcer {
  event Announcement(uint256 indexed schemeId, address indexed stealthAddress, address indexed caller,
                     bytes ephemeralPubKey, bytes metadata);
  function announce(uint256 schemeId, address dest, bytes calldata epk, bytes calldata meta) external {
    emit Announcement(schemeId, dest, msg.sender, epk, meta);
  }
}`
const output = JSON.parse(solc.compile(JSON.stringify({
  language: 'Solidity', sources: { 'test.sol': { content: source } },
  settings: { evmVersion: 'shanghai', outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } } }
})))
const url = 'http://127.0.0.1:18575'
const provider = new JsonRpcProvider(url)
const dir = mkdtempSync(join(tmpdir(), 'entitlement-anvil-'))
const rnd = () => randomBytes(32).toString('hex')
const signKey = () => generateKeyPairSync('ed25519').privateKey
async function deploy(name, owner) {
  const a = output.contracts['test.sol'][name]
  const contract = await new ContractFactory(a.abi, a.evm.bytecode.object, owner).deploy()
  return contract.waitForDeployment()
}
async function locator(pending) {
  const receipt = await (await pending).wait()
  return { txHash: receipt.hash, logIndex: receipt.logs[0].index }
}

async function run() {
  assert.equal((await provider.getNetwork()).chainId, 31337n)
  assert.match(await provider.send('web3_clientVersion', []), /anvil/i)
  const info = await provider.send('anvil_nodeInfo', [])
  assert(!info.forkConfig?.forkUrl, 'Use a disposable local chain without a fork')
  const owner = await provider.getSigner(0)
  const token = await deploy('Token', owner)
  const announcer = await deploy('Announcer', owner)
  const keys = Array.from({ length: 4 }, signKey)
  const rpc = rpcReader(url)
  const deployment = { chain: 31337, asset: token.target.toLowerCase(), announcer: announcer.target.toLowerCase(),
    genesis: (await block(rpc, '0x0')).hash }
  const policy = { roster: keys.map(identity), announcer: deployment.announcer }
  const agent = signKey()
  const terms = { chain: 31337, asset: deployment.asset, payer: owner.address.toLowerCase(),
    agent: identity(agent), job: rnd(), amount: '50000000' }
  const recipient = generateRandomKeys()
  const scanner = createScanner(recipient.trackingKey, recipient.metaAddress.slice(0, 33))
  const dest = destinationOf(generateStealthAddress(recipient.metaAddress))
  const salt = rnd(), commitment = commit(terms, dest, salt)
  // Adversarial second job attempts to reuse the payment after a restart.
  const second = { ...terms, job: rnd() }, secondCommit = commit(second, dest, salt)
  const filename = i => join(dir, i + '.sqlite')
  const start = () => keys.map((key, i) => openWitness({ key, policy, deployment, rpc: rpcReader(url), file: filename(i) }))
  const checker = () => openVerifier({ policy, file: filename('verifier') })
  const voters = start()
  for (const w of voters) {
    await w.register(terms, commitment)
    await w.register(second, secondCommit)
  }

  const transfer = await locator(token.transfer(dest.stealthAddress, terms.amount))
  const announcement = await locator(announcer.announce(3, dest.stealthAddress, dest.ephemeralPublicKey, dest.metadata))
  const ref = { transfer, announcement }
  assert.equal(await token.balanceOf(dest.stealthAddress), BigInt(terms.amount))
  if ((await block(rpc, 'finalized')).height < (await block(rpc, 'latest')).height)
    await assert.rejects(voters[0].observe(terms, commitment, ref, salt), /PENDING_FINALITY/)
  await provider.send('anvil_mine', ['0x80'])
  await assert.rejects(voters[0].observe(terms, commitment, { transfer: announcement, announcement }, salt), /LOG_ORIGIN/)
  const votes = await Promise.all(voters.map(w => w.observe(terms, commitment, ref, salt)))
  const evidence = await readEvidence(rpc, deployment, ref, salt)
  const match = matchedAddressOf(scanner, evidence.announcement, scanAnnouncement)
  assert.equal(match, dest.stealthAddress)
  const request = { audience: 'devnet.test', nonce: rnd() }
  const presentation = disclose(agent, policy, terms, commitment, evidence, match, votes.slice(0, 3), request)
  const excluded = [match, salt, transfer.txHash, announcement.txHash, dest.ephemeralPublicKey]
  for (const s of excluded) assert(!JSON.stringify(presentation).includes(s))
  const verifier = checker()
  assert.equal(verifier.verify(terms, commitment, request, presentation), 'PAID')
  verifier.close()
  voters.forEach(w => w.close())

  const reopened = checker()
  assert.throws(() => reopened.verify(terms, commitment, request, presentation), /REPLAY/)
  reopened.close()
  for (const [i, w] of start().entries()) {
    await assert.rejects(w.observe(second, secondCommit, ref, salt), /REUSED_LOG/)
    assert.deepEqual(await w.observe(terms, commitment, ref, salt), votes[i])
    w.close()
    const file = readFileSync(filename(i))
    for (const s of excluded) assert(!file.includes(s))
  }
  console.log('PASS | test token transferred | scheme 3 scanned | 3/4 PAID | replay and double credit rejected')
}

try { await run() } finally {
  provider.destroy()
  rmSync(dir, { recursive: true, force: true })
}
