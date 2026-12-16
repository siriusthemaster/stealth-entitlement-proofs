import { DatabaseSync } from 'node:sqlite'
import { check, hash, hex } from '../encoding.mjs'
import { identity, verifier, witness } from '../receipt.mjs'
import { block, network, readEvidence } from './rpc.mjs'

const pin = (terms, commitment) => hash('devnet/registration', { terms, commitment })

function journal(file, binding) {
  const db = new DatabaseSync(file)
  const atomic = fn => {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  try {
    db.exec(`
      PRAGMA synchronous=FULL;
      PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS binding (id INTEGER PRIMARY KEY CHECK(id=1), digest TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS jobs (
        job TEXT PRIMARY KEY, digest TEXT NOT NULL, height INTEGER NOT NULL, block TEXT NOT NULL,
        vote TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS spent (locator TEXT PRIMARY KEY) STRICT;
      CREATE TABLE IF NOT EXISTS challenges (nonce TEXT PRIMARY KEY) STRICT;
    `)
    atomic(() => {
      const digest = hash('devnet/binding', binding)
      db.prepare('INSERT OR IGNORE INTO binding VALUES(1,?)').run(digest)
      check(db.prepare('SELECT digest FROM binding').get().digest === digest, 'JOURNAL_SCOPE')
    })
    return { db, atomic, close: () => db.close() }
  } catch (error) {
    db.close()
    throw error
  }
}

// One file and one independent RPC per witness. The caller authenticates the
// agreed terms and opening out of band. Never accept arbitrary chain data here.
export function openWitness({ file, key, rpc, policy, deployment }) {
  const p = structuredClone(policy)
  const d = structuredClone(deployment)
  p.roster.sort()
  check(p.announcer === d.announcer && p.roster.includes(identity(key)), 'POLICY')
  const { db, atomic, close } = journal(file, { witness: identity(key), policy: p, deployment: d })
  const load = job => db.prepare('SELECT * FROM jobs WHERE job=?').get(job)
  const record = (terms, commitment, height, evidence) => {
    check(terms.chain === d.chain && terms.asset === d.asset, 'DEPLOYMENT')
    const voter = witness(key, p, { head: () => height, resolve: () => evidence })
    voter.register(terms, commitment)
    return voter
  }
  return {
    close,
    async register(agreed, commitment) {
      const terms = structuredClone(agreed)
      await network(rpc, d)
      const head = await block(rpc, 'latest')
      record(terms, commitment, head.height)
      const digest = pin(terms, commitment)
      return atomic(() => {
        const prior = load(terms.job)
        if (prior) {
          check(prior.digest === digest, 'REGISTRATION_CONFLICT')
          return { height: prior.height, hash: prior.block }
        }
        db.prepare('INSERT INTO jobs(job,digest,height,block) VALUES(?,?,?,?)')
          .run(terms.job, digest, head.height, head.hash)
        return head
      })
    },
    async observe(agreed, commitment, reference, salt) {
      const terms = structuredClone(agreed)
      const prior = load(hex(terms.job, 32))
      check(prior && prior.digest === pin(terms, commitment), 'REGISTRATION')
      const evidence = await readEvidence(rpc, d, structuredClone(reference), salt,
        { height: prior.height, hash: prior.block })
      const voter = record(terms, commitment, prior.height, evidence)
      // No await inside the transaction. Recheck after the RPC read to handle races.
      return atomic(() => {
        const current = load(terms.job)
        check(current?.digest === prior.digest && current.block === prior.block, 'REGISTRATION')
        const vote = voter.observe(terms.job)
        if (current.vote) {
          check(current.vote === vote.sig, 'CONFLICT')
          return vote
        }
        for (const { chain, txHash, logIndex } of [evidence.transfer, evidence.announcement]) {
          const locator = hash('devnet/log', { chain, txHash, logIndex })
          check(db.prepare('INSERT OR IGNORE INTO spent VALUES(?)').run(locator).changes === 1, 'REUSED_LOG')
        }
        db.prepare('UPDATE jobs SET vote=? WHERE job=?').run(vote.sig, terms.job)
        return vote
      })
    }
  }
}

// The verifier supplies its own pinned terms, commitment, audience and fresh nonce.
// A successful presentation consumes the nonce even across process restarts.
export function openVerifier({ file, policy }) {
  const p = structuredClone(policy)
  p.roster.sort()
  const { db, atomic, close } = journal(file, { verifier: p })
  return { close, verify(terms, commitment, request, presentation) {
    return atomic(() => {
      const result = verifier(p)(terms, commitment, request, presentation)
      check(db.prepare('INSERT OR IGNORE INTO challenges VALUES(?)').run(request.nonce).changes === 1, 'REPLAY')
      return result
    })
  } }
}
