// Ephemeral side adapter: maps ERC-8441 scheme 3 SDK output and scan results to the
// normalized destination fields used by seer/receipt.mjs. No keys leave this module.

const hex = b => '0x' + Buffer.from(b).toString('hex')
const bytes = h => Buffer.from(h.slice(2), 'hex')

// The SDK returns EIP-55 checksummed addresses; the reference model accepts lowercase hex only.
export const lower = a => a.toLowerCase()

// Payer side, step 1: destination committed before payment.
export function destinationOf(payment, metadata) {
  return {
    schemeId: 3,
    stealthAddress: lower(payment.stealthAddress),
    ephemeralPublicKey: hex(payment.ephemeralPubKey),
    metadata: metadata ?? hex(Uint8Array.of(payment.viewTag))
  }
}

// Agent side, step 5: scan the normalized announcement locally and return the matched
// address in lowercase, or null when the announcement is not for this recipient.
export function matchedAddressOf(scanner, announcement, scanAnnouncement) {
  const match = scanAnnouncement(scanner, {
    schemeId: announcement.schemeId,
    stealthAddress: announcement.stealthAddress,
    ephemeralPubKey: bytes(announcement.ephemeralPublicKey),
    metadata: bytes(announcement.metadata)
  })
  return match ? lower(match.stealthAddress) : null
}
