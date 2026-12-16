// The only network boundary. Never send jobs, salts, agent identities or keys to the RPC.
import { Interface, toQuantity } from 'ethers'
import { check } from '../encoding.mjs'

const abi = new Interface([
  'event Transfer(address indexed from, address indexed to, uint256 value)',
  'event Announcement(uint256 indexed schemeId, address indexed stealthAddress, address indexed caller, bytes ephemeralPubKey, bytes metadata)'
])

export function rpcReader(url) {
  const endpoint = new URL(url)
  check(endpoint.protocol === 'https:' || (endpoint.protocol === 'http:' &&
    ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname)), 'RPC_URL')
  let id = 0
  return async (method, params) => {
    check(['eth_chainId', 'eth_getBlockByNumber', 'eth_getTransactionReceipt'].includes(method), 'RPC_METHOD')
    const request = { jsonrpc: '2.0', id: ++id, method, params }
    const response = await fetch(endpoint, { method: 'POST', redirect: 'error',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(request),
      signal: AbortSignal.timeout(10000) })
    check(response.ok, 'RPC_HTTP')
    const msg = await response.json()
    check(msg.jsonrpc === '2.0' && msg.id === request.id && !msg.error && 'result' in msg, 'RPC_RESPONSE')
    return msg.result
  }
}

function quantity(value) {
  check(typeof value === 'string' && /^0x(?:0|[1-9a-f][0-9a-f]*)$/.test(value) &&
    Number.isSafeInteger(Number(value)), 'RPC_QUANTITY')
  return Number(value)
}

function blockHash(value) {
  check(typeof value === 'string' && /^0x[0-9a-f]{64}$/.test(value), 'BLOCK_HASH')
  return value
}

export async function block(rpc, tag) {
  const result = await rpc('eth_getBlockByNumber', [tag, false])
  check(result, tag === 'finalized' ? 'FINALITY_UNAVAILABLE' : 'BLOCK_MISSING')
  const height = quantity(result.number)
  if (tag.startsWith('0x')) check(toQuantity(height) === tag, 'BLOCK_HEIGHT')
  return { height, hash: blockHash(result.hash) }
}

export async function network(rpc, deployment) {
  check(quantity(await rpc('eth_chainId', [])) === deployment.chain, 'CHAIN')
  check((await block(rpc, '0x0')).hash === deployment.genesis, 'GENESIS')
}

async function event(rpc, chain, ref, expected, emitter, receipts) {
  const { txHash, logIndex } = ref
  blockHash(txHash)
  check(Number.isSafeInteger(logIndex) && logIndex >= 0, 'LOG_INDEX')
  if (!receipts.has(txHash)) receipts.set(txHash, rpc('eth_getTransactionReceipt', [txHash]))
  const receipt = await receipts.get(txHash)
  check(receipt && receipt.transactionHash === txHash && receipt.status === '0x1', 'RECEIPT')
  const matches = receipt.logs.filter(l => quantity(l.logIndex) === logIndex)
  check(matches.length === 1, 'LOG_INDEX')
  const [log] = matches
  check(log.removed === false && log.transactionHash === txHash && log.address === emitter &&
    log.blockHash === receipt.blockHash && log.blockNumber === receipt.blockNumber, 'LOG_ORIGIN')
  const args = abi.decodeEventLog(expected, log.data, log.topics)
  // Reject ambiguous encodings, truncated payloads and ignored trailing bytes.
  const encoded = abi.encodeEventLog(expected, args)
  check(encoded.data === log.data && encoded.topics.length === log.topics.length &&
    encoded.topics.every((t, i) => t === log.topics[i]), 'LOG_ENCODING')
  const common = { chain, txHash, logIndex, blockNumber: quantity(receipt.blockNumber),
    blockHash: blockHash(receipt.blockHash), status: 1, emitter, event: expected }
  if (expected === 'Transfer') return { ...common, from: args.from.toLowerCase(),
    to: args.to.toLowerCase(), amount: args.value.toString() }
  check(args.schemeId === 3n && args.ephemeralPubKey.length === 2 + 1121 * 2, 'SCHEME_3')
  return { ...common, schemeId: 3, stealthAddress: args.stealthAddress.toLowerCase(),
    ephemeralPublicKey: args.ephemeralPubKey, metadata: args.metadata }
}

// ref identifies two block-global log indices. They may be in the same transaction.
// Require the RPC's finalized tag and canonical block hashes, never a caller's flag.
export async function readEvidence(rpc, deployment, ref, salt, registrationBlock) {
  const { chain, asset, announcer } = deployment
  await network(rpc, deployment)
  const receipts = new Map()
  const [transfer, announcement] = await Promise.all([
    event(rpc, chain, ref.transfer, 'Transfer', asset, receipts),
    event(rpc, chain, ref.announcement, 'Announcement', announcer, receipts)
  ])
  const final = await block(rpc, 'finalized')
  check(Math.max(transfer.blockNumber, announcement.blockNumber) <= final.height, 'PENDING_FINALITY')
  const canonical = new Map()
  for (const {height, hash} of [final, ...(registrationBlock ? [registrationBlock] : []),
    ...[transfer, announcement].map(e => ({ height: e.blockNumber, hash: e.blockHash }))]) {
    if (!canonical.has(height)) canonical.set(height, (await block(rpc, toQuantity(height))).hash)
    check(canonical.get(height) === hash, 'REORG')
  }
  return { transfer: { ...transfer, finalized: true }, announcement: { ...announcement, finalized: true }, salt }
}
