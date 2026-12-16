// Local reference profile. Inputs are plain JSON. Chain reads and the scan are trusted
// adapter boundaries. No network, chain finality algorithm or stealth keys here.
import { sign, createPublicKey } from 'node:crypto'
import { authenticate, check, frame, hash, hex, publicKey } from './encoding.mjs'

const domain = tag => 'entitlement/v1/' + tag
const digest = (tag, value) => hash(domain(tag), value)
const signBody = (key, tag, body) => sign(null, frame(domain(tag), body), key).toString('hex')
const verify = (pub, tag, body, sig) => authenticate(publicKey(pub), domain(tag), body, sig)

export function identity(key) {
  check(key.asymmetricKeyType === 'ed25519', 'KEY')
  return createPublicKey(key).export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex')
}

function exact(obj, fields) {
  const keys = fields.split(' ')
  check(obj && Object.getPrototypeOf(obj) === Object.prototype &&
    Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k)), 'FIELDS')
}
function bytes(value, n) {
  check(typeof value === 'string' && /^0x(?:[0-9a-f]{2})+$/.test(value) &&
    (!n || value.length === 2 + 2 * n), 'BYTES')
  return value
}
function scope(policy) {
  const { roster, announcer } = policy
  bytes(announcer, 20)
  check(Array.isArray(roster) && roster.length === 4 && new Set(roster).size === 4, 'ROSTER')
  for (const pub of roster) hex(pub, 32)
  return digest('policy', { announcer, roster: [...roster].sort() })
}
function registration(policy, terms, commitment) {
  exact(terms, 'job chain asset amount payer agent')
  hex(terms.job, 32)
  hex(terms.agent, 32)
  check(!policy.roster.includes(terms.agent), 'ROLE')
  bytes(terms.asset, 20)
  bytes(terms.payer, 20)
  check(Number.isSafeInteger(terms.chain) && terms.chain > 0, 'CHAIN')
  check(typeof terms.amount === 'string' && /^[1-9][0-9]{0,77}$/.test(terms.amount) &&
    BigInt(terms.amount) < 2n ** 256n, 'AMOUNT')
  return { scope: scope(policy), terms: digest('terms', terms), commitment: hex(commitment, 32) }
}

// Payer after derivation, agent after scan. Never hash a raw wallet or scanner object.
export function commit(terms, destination, salt) {
  const { schemeId, stealthAddress, ephemeralPublicKey, metadata } = destination
  check(schemeId === 3, 'SCHEME')
  bytes(stealthAddress, 20)
  bytes(ephemeralPublicKey)
  bytes(metadata)
  return digest('destination', { terms: digest('terms', terms), schemeId, stealthAddress,
    ephemeralPublicKey, metadata, salt: hex(salt, 32) })
}

function locator(chain, event) {
  const { txHash, logIndex } = event
  bytes(txHash, 32)
  check(Number.isSafeInteger(logIndex) && logIndex >= 0, 'INDEX')
  return digest('log', { chain, txHash, logIndex })
}

function inspect(policy, terms, commitment, { transfer, announcement, salt }, after) {
  const reg = registration(policy, terms, commitment)
  for (const log of [transfer, announcement]) {
    check(log && log.chain === terms.chain && log.status === 1 && log.finalized === true &&
      Number.isSafeInteger(log.blockNumber) && log.blockNumber > after, 'RECEIPT')
  }
  check(transfer.event === 'Transfer' && transfer.emitter === terms.asset &&
    transfer.from === terms.payer && transfer.amount === terms.amount &&
    transfer.to === announcement.stealthAddress, 'TRANSFER')
  check(announcement.event === 'Announcement' && announcement.emitter === policy.announcer &&
    commit(terms, announcement, salt) === commitment, 'ANNOUNCEMENT')
  const paid = locator(terms.chain, transfer)
  const announced = locator(terms.chain, announcement)
  check(paid !== announced, 'SAME_LOG')
  const settlement = digest('settlement', { terms: reg.terms, paid, announced, salt })
  return { body: { ...reg, settlement }, paid, announced }
}

// Instantiate once per witness. The operator supplies its own chain reader.
// register() is an authenticated, pre-payment operation in this model.
export function witness(key, policy, reader) {
  const pub = identity(key)
  const pinned = structuredClone(policy)
  scope(pinned)
  check(pinned.roster.includes(pub), 'ROSTER')
  const jobs = new Map()
  const used = new Map()
  return {
    register(terms, commitment) {
      registration(pinned, terms, commitment)
      const after = reader.head(terms.chain)
      check(Number.isSafeInteger(after) && after >= 0, 'HEAD')
      check(!jobs.has(terms.job), 'DUPLICATE_JOB')
      jobs.set(terms.job, { terms: structuredClone(terms), commitment, after })
    },
    observe(job, reference) {
      const row = jobs.get(job)
      check(row, 'UNREGISTERED')
      const evidence = reader.resolve(row.terms.chain, reference)
      const { body, paid, announced } = inspect(pinned, row.terms, row.commitment, evidence, row.after)
      check(!row.settlement || row.settlement === body.settlement, 'CONFLICT')
      for (const id of [paid, announced]) check(!used.has(id) || used.get(id) === job, 'REUSED_LOG')
      // Synchronous in-memory journal. A deployment needs atomic durable writes.
      row.settlement = body.settlement
      used.set(paid, job)
      used.set(announced, job)
      return { pub, sig: signBody(key, 'vote', body) }
    }
  }
}

function quorum(policy, body, votes) {
  check(Array.isArray(votes) && votes.length >= 3 && votes.length <= 4, 'QUORUM')
  const seen = new Set()
  for (const vote of votes) {
    exact(vote, 'pub sig')
    check(policy.roster.includes(vote.pub) && !seen.has(vote.pub), 'ROSTER')
    verify(vote.pub, 'vote', body, vote.sig)
    seen.add(vote.pub)
  }
}

function consent(body, { audience, nonce }) {
  check(typeof audience === 'string' && audience.length > 0, 'AUDIENCE')
  return { body, audience, nonce: hex(nonce, 32) }
}

// Local to the agent. matchedAddress must come from Ephemeral's successful scan.
// The job key is independent of all stealth viewing and spending keys.
export function disclose(key, policy, terms, commitment, evidence, matchedAddress, votes, request) {
  check(identity(key) === terms.agent, 'AGENT')
  // Only witnesses know their registration heights. The agent relies on the quorum
  // for ordering and checks positive block heights, the opening and the local match.
  const { body } = inspect(policy, terms, commitment, evidence, 0)
  check(matchedAddress === evidence.transfer.to, 'SCAN')
  quorum(policy, body, votes)
  return { settlement: body.settlement, votes: votes.map(({ pub, sig }) => ({ pub, sig })),
    signature: signBody(key, 'consent', consent(body, request)) }
}

// The verifier supplies the expected job, pre-payment commitment, roster and
// challenge independently of the presentation. Keep this instance across calls.
export function verifier(policy) {
  const pinned = structuredClone(policy)
  const consumed = new Set()
  return (terms, commitment, request, presentation) => {
    exact(presentation, 'settlement votes signature')
    const body = { ...registration(pinned, terms, commitment),
      settlement: hex(presentation.settlement, 32) }
    const message = consent(body, request)
    check(!consumed.has(message.nonce), 'REPLAY')
    quorum(pinned, body, presentation.votes)
    verify(terms.agent, 'consent', message, presentation.signature)
    consumed.add(message.nonce)
    return 'PAID'
  }
}
