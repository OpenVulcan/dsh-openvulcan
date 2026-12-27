// Match bytes before UTF-8 decoding, independently for each stream. The failure
// links let us emit everything except a still-possible prefix immediately.
// 在 UTF-8 解码前逐字节匹配。每条流独立，只保留仍可能匹配密钥的末尾前缀。
const mask = Buffer.from('[redacted]')
// Most prefixes have just one continuation. Allocate a map only for branches.
// 绝大多数前缀只有一个后继，只有遇到分叉时才分配映射表。
const maxStates = 262144
const node = (depth: number) => ({ depth, byte: -1, child: 0, others: undefined as Map<number, number> | undefined,
  fallback: 0, match: 0 })
type State = ReturnType<typeof node>

function edge(state: State, byte: number) {
  return state.byte === byte ? state.child : state.others?.get(byte)
}
function advance(states: State[], index: number, byte: number) {
  let next = edge(states[index]!, byte)
  while (index && !next) {
    index = states[index]!.fallback
    next = edge(states[index]!, byte)
  }
  return next ?? 0
}

export function compileSecrets(values: string[]) {
  const states = [node(0)]
  function add(value: string) {
    let index = 0
    const bytes = Buffer.from(value)
    for (const byte of bytes) {
      const current = states[index]!
      let child = edge(current, byte)
      if (child === undefined) {
        child = states.length
        if (child >= maxStates) throw new Error('Too many secret patterns for local output protection.')
        if (!current.child) {
          current.byte = byte
          current.child = child
        } else {
          current.others ??= new Map()
          current.others.set(byte, child)
        }
        states.push(node(current.depth + 1))
      }
      index = child
    }
    states[index]!.match = bytes.length
  }
  for (const value of new Set(values)) {
    if (!value) continue
    add(value)
    const encoded = encodeURIComponent(Buffer.from(value).toString('utf8'))
    if (encoded !== value) add(encoded)
    if (value.includes('\n')) {
      add(value.replaceAll('\r\n', '\n'))
      add(value.replace(/\r?\n/g, '\r\n'))
    }
  }
  const queue = [0]
  for (const index of queue) {
    const current = states[index]!
    const visit = (child: number, byte: number) => {
      const next = states[child]!
      next.fallback = index ? advance(states, current.fallback, byte) : 0
      next.match ||= states[next.fallback]!.match
      queue.push(child)
    }
    if (current.child) visit(current.child, current.byte)
    current.others?.forEach(visit)
  }
  return () => new MaskStream(states)
}

class MaskStream {
  private cursor = 0
  private pending: Buffer = Buffer.alloc(0)
  private spans: { start: number; end: number }[] = []
  constructor(private states: State[]) {}

  push(chunk: Buffer): Buffer {
    const held = this.pending.length
    const data = held ? Buffer.concat([this.pending, chunk]) : chunk
    for (let offset = held; offset < data.length; offset++) {
      this.cursor = advance(this.states, this.cursor, data[offset]!)
      const size = this.states[this.cursor]!.match
      if (!size) continue
      const end = offset + 1
      let start = end - size
      // Do not flush a shorter match inside a still-possible longer secret.
      // 短密钥可能位于长密钥内部，此时不能提前输出前面的字节。
      while (this.spans.length && this.spans.at(-1)!.end > start) {
        start = Math.min(start, this.spans.pop()!.start)
      }
      this.spans.push({ start, end })
    }
    return this.drain(data, data.length - this.states[this.cursor]!.depth)
  }

  private drain(data: Buffer, safe: number) {
    let start = 0
    let count = 0
    const parts: Buffer[] = []
    for (const range of this.spans) {
      if (range.start > safe) break
      if (range.start > start) parts.push(data.subarray(start, range.start))
      // A negative start overlaps a replacement already emitted in a previous chunk.
      // 起点为负表示与上一块已经输出的占位符重叠。
      if (range.start >= 0) parts.push(mask)
      start = range.end
      count++
    }
    if (count) this.spans.splice(0, count)
    const end = Math.max(start, safe)
    for (const range of this.spans) {
      range.start -= end
      range.end -= end
    }
    this.pending = Buffer.from(data.subarray(end))
    const text = data.subarray(start, end)
    return parts.length ? Buffer.concat([...parts, text]) : text
  }

  end(complete: boolean) {
    this.cursor = 0
    if (complete) return this.drain(this.pending, this.pending.length)
    const hidden = this.pending.length > 0
    this.pending = Buffer.alloc(0)
    this.spans = []
    return hidden ? mask : this.pending
  }
}
