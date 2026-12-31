import { InvalidLog } from './format.ts'

// Node can finish successfully with 1–3 bytes of the next frame buffered.
// Follow the same frame boundaries as DSH's JSONL backend, independently of
// the decoder. Only the magic/descriptor and block headers need buffering.
// Node 可能忽略下一帧的前 1～3 字节。独立检查 DSH 帧边界，仅缓存帧头和块头。
export class ZstdFrames {
  private readonly field = Buffer.alloc(5)
  private phase: 'frame' | 'options' | 'block' | 'payload' | 'checksum' = 'frame'
  private remaining = this.field.length
  private checksum = false
  private last = false
  private completed = false

  // In header mode return the offset immediately after the first frame.
  // 仅读取文件头时，返回首帧在当前块中的结束偏移。
  push(chunk: Buffer, firstOnly = false): number | undefined {
    let offset = 0
    while (offset < chunk.length || !this.remaining) {
      const n = Math.min(this.remaining, chunk.length - offset)
      if (this.phase === 'frame' || this.phase === 'block') {
        const width = this.phase === 'frame' ? this.field.length : 3
        chunk.copy(this.field, width - this.remaining, offset, offset+n)
      }
      offset += n
      this.remaining -= n
      if (this.remaining) break
      if (this.phase === 'frame') {
        const flags = this.field[4]!
        if (this.field.readUInt32LE() !== 0xfd2fb528 || flags & 0x18) throw new InvalidLog()
        const single = !!(flags & 0x20)
        const dict = flags & 3
        const size = flags >>> 6
        this.checksum = !!(flags & 4)
        this.remaining = (single ? 0 : 1) + (dict === 3 ? 4 : dict) + (size ? 1 << size : Number(single))
        this.phase = 'options'
      } else if (this.phase === 'options' || (this.phase === 'payload' && !this.last)) {
        this.phase = 'block'
        this.remaining = 3
      } else if (this.phase === 'block') {
        const block = this.field.readUIntLE(0,3)
        const kind = (block >>> 1) & 3
        if (kind === 3) throw new InvalidLog()
        this.last = !!(block & 1)
        this.phase = 'payload'
        this.remaining = kind === 1 ? 1 : block >>> 3
      } else if (this.phase === 'payload' && this.checksum) {
        this.phase = 'checksum'
        this.remaining = 4
      } else {
        this.completed = true
        this.phase = 'frame'
        this.remaining = this.field.length
        if (firstOnly) return offset
      }
    }
  }

  finish() {
    if (!this.completed || this.phase !== 'frame' || this.remaining !== this.field.length) throw new InvalidLog()
  }
}

export async function* checkedFrames(chunks: AsyncIterable<Buffer>) {
  const frames = new ZstdFrames()
  for await (const chunk of chunks) {
    frames.push(chunk)
    yield chunk
  }
  frames.finish()
}
