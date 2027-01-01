// Adapted from PersistentJZH/dsh-cobot 3.4.1 (MIT). See THIRD_PARTY_NOTICES.md.
import { redact } from './redact.ts'

// Compact text projections share the same redaction and Unicode-safe limits.
export function compact(input: string, limit = 8000, tail = false) {
  const text = redact(input).replace(/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/gu, '')
  if (text.length <= limit) return text
  const part = tail
    ? text.slice(1 - limit).replace(/^[\udc00-\udfff]/u, '')
    : text.slice(0, limit - 1).replace(/[\ud800-\udbff]$/u, '')
  return tail ? '…' + part : part + '…'
}
