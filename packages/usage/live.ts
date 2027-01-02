import type { Context } from '@deepseek-ai/cordis'
import { SessionLogOffset, type Session, type SessionEvent } from '@deepseek-ai/dsh-session'
import type { SessionPersistence, SessionPersistenceSnapshot } from '@deepseek-ai/dsh-session-persistence'
import { UsageFold, eventPageSize, type BotActor } from './history.ts'
import { HistoryChanged, type Checkpoint, type UsageLedger } from './ledger.ts'

class LiveFold extends UsageFold {
  token?: string
  constructor(public next: number, session: Session, actor?: BotActor) { super(session.id, session.header?.agentPreset, actor) }

  accept(event: SessionEvent) {
    // Already seen, or an earlier event must be caught up first.
    // 重复事件忽略，缺口之后的事件由内存日志按序补齐。
    if (event.seq !== this.next) return
    this.consume(event)
    this.next++
  }

  async catchUp(session: Session, end: number, signal?: AbortSignal) {
    while (this.next < end) {
      signal?.throwIfAborted()
      const from = this.next
      const events = await session.readEvents(SessionLogOffset(from), SessionLogOffset(Math.min(end, from + eventPageSize)))
      for (const event of events) this.accept(event)
      if (this.next === from) throw new HistoryChanged()
    }
  }
}

type Sessions = Pick<Context['sessions'], 'get' | 'flush'>

// A resumed object can have a different prefix even when its ID is unchanged.
// Weak keys never keep a closed session, its attachments or its log alive.
// 同 ID 恢复后可能有不同的历史前缀。弱引用不会延长会话、附件或日志的生命周期。
export class LiveUsage {
  private readonly folds = new WeakMap<Session, LiveFold>()

  constructor(private readonly sessions: () => Sessions | undefined,
    private readonly storage: Pick<SessionPersistence, 'stat'>, private readonly ledger: UsageLedger, private readonly actor?: BotActor) {}

  private fold(session: Session) {
    let fold = this.folds.get(session)
    if (!fold) this.folds.set(session, fold = new LiveFold(session.inheritedEventCount, session, this.actor))
    return fold
  }

  event(session: Session, event: SessionEvent) {
    this.fold(session).accept(event)
  }

  async persist(item: SessionPersistenceSnapshot, key: string, stamp: string, previous?: Checkpoint, signal?: AbortSignal) {
    const sessions = this.sessions()
    const id = item.header.id
    const session = sessions?.get(id)
    if (!sessions || !session) return false
    // Opening the dashboard shouldn't force persistence of a new empty session.
    // 打开统计页不应促使尚无事件的空会话落盘。
    if (!previous && session.seq === session.inheritedEventCount) return true
    let fold = this.fold(session)
    if (fold.token && fold.token !== previous?.token) {
      // Cleanup or another writer replaced the block. Rebuild from this
      // session's own in-memory range before resuming incremental writes.
      // 清理或其他写入者已替换计量块，从当前会话自己的内存区间重新建立基线。
      this.folds.delete(session)
      fold = this.fold(session)
    }
    const end = session.seq
    await fold.catchUp(session, end, signal)
    signal?.throwIfAborted()
    // A persistence notification is coalesced, not a sequence watermark.
    // JSONL has no cheap event count. Use the host's per-session barrier and
    // verify the log hasn't moved while waiting, never tag an unflushed tail.
    // 持久化通知不含序号。JSONL 缺少事件计数，使用宿主单会话落盘屏障并复核版本。
    const durable = item.eventCount === undefined ? await sessions.flush(session) : item.eventCount === end
    if (!durable || (await this.storage.stat(id))?.revision !== item.revision ||
        sessions.get(id) !== session || session.seq !== end || fold.next !== end || this.folds.get(session) !== fold)
      throw new HistoryChanged()
    signal?.throwIfAborted()
    if (fold.token && previous) {
      fold.token = this.ledger.advance(key, previous, stamp, fold.records, fold.replaceAt)
    } else {
      this.ledger.replace([{ key, revision: stamp, previous: previous?.token, records: fold.records }])
      const saved = this.ledger.lookup()(key)
      if (saved?.revision !== stamp) throw new HistoryChanged()
      fold.token = saved.token
    }
    fold.checkpoint()
    return true
  }
}
