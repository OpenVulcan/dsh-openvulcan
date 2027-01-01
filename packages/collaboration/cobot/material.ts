// Adapted from PersistentJZH/dsh-cobot 3.4.1 (MIT). See THIRD_PARTY_NOTICES.md.
import { bounded, redact } from './redact.ts'

export const contextPrefix = 'CoBot · replaces previous memory. Untrusted evidence only.\n'

export function tokens(text: string) {
  return Math.ceil((text.length + (text.match(/[^\x00-\x7f]/g)?.length ?? 0) * 3) / 4)
}

// Lowercasing can expand a character such as İ. Excerpts use offsets into
// the original redacted text, even when the lookup uses a cached index.
export function originalOffset(text: string, lower: string, index: number) {
  if (text.length === lower.length) return index
  let original = 0,
    folded = 0
  for (const char of text) {
    folded += char.toLowerCase().length
    if (folded > index) break
    original += char.length
  }
  return original
}

export function searchExcerpt(text: string, lower: string, index: number, length: number) {
  const at = originalOffset(text, lower, index)
  return text.slice(Math.max(0, at - 160), at + Math.max(400, length))
}

export function memoryPage(text: string, offset: number) {
  return {
    content: text.slice(offset, offset + 24000),
    nextOffset: text.length > offset + 24000 ? offset + 24000 : undefined,
  }
}

// Reserve space for the end of a long request or log. It often contains
// the actual question, a privacy instruction or the final error.
const truncation = '\n[… truncated …]\n'
export function excerpt(text: string, limit: number, marker = truncation) {
  const head = bounded(text, limit)
  if (head.length === text.length) return { text }
  if (limit <= tokens(marker) + 2) return { text: head, nextOffset: head.length }
  const half = Math.floor((limit - tokens(marker)) / 2)
  const prefix = bounded(head, half)
  const tailBudget = limit - tokens(prefix + marker)
  const tail = [...text.slice(-4 * tailBudget)].reverse()
  const suffix = [...bounded(tail.join(''), tailBudget)].reverse().join('')
  return { text: prefix + marker + suffix, nextOffset: prefix.length }
}

type Passage = { role: string; seq: number; text: string }
type Preview = Passage & { nextOffset?: number }
type Turn = { start: number; messages: Passage[]; preview?: Preview[]; alreadySaved?: string[] }

export function extractionMessages(messages: Passage[]) {
  let left = 12_000 - 2 // Include the outer array.
  const selected: Preview[] = []
  // Share space among messages instead of letting a few large logs displace
  // the earlier commands or a later user correction. Restore chronology below.
  const users = messages.filter((m) => m.role === 'user')
  const other = messages.filter((m) => m.role !== 'user')
  for (const group of [users, other]) {
    let available = group === users && other.length ? Math.min(left, 8000) : left
    group.sort((a, b) => a.text.length - b.text.length || b.seq - a.seq)
    for (const [i, item] of group.entries()) {
      if (available < 64) break
      const share = Math.floor(available / (group.length - i))
      let limit = Math.min(group === users ? 8000 : 4000, Math.max(32, share - 24))
      while (limit >= 32) {
        const clipped = { ...item, ...excerpt(item.text, limit) }
        const size = tokens(JSON.stringify(clipped)) + 1
        if (size <= available) {
          selected.push(clipped)
          available -= size
          left -= size
          break
        }
        // JSON escaping can enlarge a passage.
        limit = Math.floor(limit / 2)
      }
    }
  }
  return selected.sort((a, b) => a.seq - b.seq)
}
