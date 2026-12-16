import { createHash, createPublicKey, verify } from 'node:crypto'

export function check(ok, code) {
  if (!ok) throw new Error(code)
}

// A strict integer and printable ASCII subset of RFC 8785. Reject rather
// than silently normalizing overlong, ambiguous or non-canonical input.
export function canonical(value, depth = 0) {
  check(depth <= 12, 'DEPTH')
  if (typeof value === 'string') {
    check(/^[ -~]*$/.test(value), 'ASCII')
    return JSON.stringify(value)
  }
  if (typeof value === 'number') {
    check(Number.isSafeInteger(value) && !Object.is(value, -0), 'INTEGER')
    return String(value)
  }
  const child = v => canonical(v, depth + 1)
  if (Array.isArray(value)) return '[' + value.map(child).join(',') + ']'
  check(value && Object.getPrototypeOf(value) === Object.prototype, 'TYPE')
  return '{' + Object.keys(value).sort()
    .map(k => child(k) + ':' + child(value[k])).join(',') + '}'
}

export function parse(bytes) {
  check(Buffer.isBuffer(bytes) && bytes.length <= 4194304, 'SIZE')
  const value = JSON.parse(bytes.toString('utf8'))
  check(bytes.equals(Buffer.from(canonical(value) + '\n')), 'NONCANONICAL')
  return value
}

export function frame(tag, value) {
  return Buffer.from('seer-proof/v1\0' + tag + '\0' + canonical(value))
}

export function hash(tag, value) {
  return createHash('sha256').update(frame(tag, value)).digest('hex')
}

export function hex(value, bytes) {
  check(typeof value === 'string' && value.length === bytes * 2 &&
    /^[0-9a-f]+$/.test(value), 'HEX')
  return value
}

export function publicKey(raw) {
  const der = Buffer.from('302a300506032b6570032100' + hex(raw, 32), 'hex')
  return createPublicKey({ key: der, format: 'der', type: 'spki' })
}

export function authenticate(key, tag, body, signature) {
  check(verify(null, frame(tag, body), key, Buffer.from(hex(signature, 64), 'hex')),
    'BAD_SIGNATURE_' + tag)
}
