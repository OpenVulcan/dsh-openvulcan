import { memberPortrait, portraitIds, portraitKey } from './portrait-ids.ts'
import { randomUUID } from 'node:crypto'
import { searchPageSize } from './context-window.ts'
import { lstatSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { setDispatchPolicy } from './cobot-dispatch-policy.ts'
import { check, field } from './cobot-ledger.ts'
import type { ImageBlock } from './cobot-images.ts'
import type { ModelRoute } from './model.ts'
import { digest } from './domain.ts'
import { redact } from './redact.ts'
import { directory, readText, type State, writeText } from './state.ts'

type SendResult = { accepted: true; queued?: true; id?: number }
type SendReceipt = { id: string; signature: string; result: SendResult }
const receiptLimit = 256

type CrewMetadata = { tags?: string[]; pinned?: boolean }
export type CrewBot = CrewMetadata & {
  id: string
  name: string
  role: string
  instructions: string
  avatar: number
  privateBot?: true
  petMuted?: true
  model?: ModelRoute
  access: 'chat' | 'work'
  workspaceIds?: string[]
  delegatedWorkspaceIds?: string[]
}
export type CrewGroup = CrewMetadata & {
  id: string
  name: string
  goal: string
  members: string[]
}
export type CrewMessage = {
  id: number
  room: string
  sender: string
  text: string
  at: number
  taskId?: string
  referenceTaskId?: string
  referenceSessionId?: string
  replyTo?: number
  imageCount?: number
  viaMain?: true
}

const reserved = ['all', 'everyone', '全员', '所有人', 'openvulcan', 'cobot', 'user', 'owner', 'former member']
const key = (name: string) => name.normalize('NFKC').toLowerCase().trim().replace(/\s+/gu, ' ')
const badName = /[@＠\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u
export const roomId = /^[a-f0-9-]{36}$/
export const noteLimit = 8000

// The same owner message may drive several speakers, retries and a later receipt.
export const crewUsageRun = (room: string, message: number | string) => 'crew:' + room + ':' + message

// The main assistant's grants live in preferences. Sub-bots own their grants.
// Callers still check host availability and access for every workspace.
export function botAllows(bot: CrewBot, workspaceId: string): boolean {
  return bot.access === 'work' && Array.isArray(bot.workspaceIds) && bot.workspaceIds.includes(workspaceId)
}

// Owner grants are independent. A main-assistant grant is always bounded by live preferences.
// 用户直授权独立生效，主助手转授的工作区始终受主助手当前权限约束。
function effectiveGrants(bot: CrewBot, allowed: Set<string>) {
  const inherited = bot.delegatedWorkspaceIds
  if (!inherited?.length) return bot
  const ids = bot.workspaceIds?.filter(id => !inherited.includes(id) || allowed.has(id)) ?? []
  bot.workspaceIds = ids
  bot.delegatedWorkspaceIds = inherited.filter(id => ids.includes(id))
  bot.access = bot.workspaceIds.length ? 'work' : 'chat'
  return bot
}

function mainGrants(state: State) {
  const ids = state.get<{ workspaces?: string[] }>('preferences', {}).workspaces
  return new Set(Array.isArray(ids) ? ids : [])
}

// Revoke in the same transaction as the parent change. Re-granting the parent must not revive old grants.
// 与主助手撤权同事务清除转授权，避免以后重新授权主助手时旧权限复活。
export function revokeDelegatedWorkspaces(state: State) {
  const removed: string[] = []
  if (!state.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ovbot_crew_rooms'").get()) return removed
  const allowed = mainGrants(state)
  for (const row of state.db.prepare("SELECT data FROM ovbot_crew_rooms WHERE kind='bot'").all()) {
    const bot: CrewBot = JSON.parse(String(row.data))
    if (!bot.delegatedWorkspaceIds?.some(id => !allowed.has(id))) continue
    state.db.prepare('UPDATE ovbot_crew_rooms SET data=? WHERE id=?').run(JSON.stringify(effectiveGrants(bot, allowed)), bot.id)
    removed.push(bot.id)
  }
  return removed
}

// A delegated task can outlive the chat that issued it. Re-read the current
// grant rather than trusting a cached speaker, the task room or a client ID.
export function botWorkspaces(state: State, botId: string): string[] {
  const row = state.db.prepare("SELECT data FROM ovbot_crew_rooms WHERE kind='bot' AND id=?").get(botId)
  if (!row) return []
  const bot: CrewBot = JSON.parse(String(row.data))
  if (bot.delegatedWorkspaceIds?.length) effectiveGrants(bot, mainGrants(state))
  return bot.access === 'work' && Array.isArray(bot.workspaceIds) ? bot.workspaceIds : []
}

function saveSkillIds(state: State, key: string, ids: string[]) {
  state.set(key, ids.length || key === 'crewSkills:cobot' ? ids : undefined)
}

// The skill ledger calls this inside its write transaction. Read saved grants
// directly so a temporarily unavailable workspace cannot hide a Bot's choice.
export function revokeCrewSkill(state: State, id: string) {
  const rows = state.db.prepare("SELECT key, value FROM settings WHERE (key GLOB 'crewSkills:*' OR key GLOB 'crewPinnedSkills:*') AND json_valid(value)").all()
  for (const row of rows) {
    const ids = JSON.parse(String(row.value))
    if (Array.isArray(ids) && ids.includes(id)) saveSkillIds(state, String(row.key), ids.filter(value => value !== id))
  }
}

export function crewModel(value: unknown) {
  if (value == null) return
  const { provider, model, reasoningEffort } = value as Record<string, unknown>
  return { provider: field(provider, 512), model: field(model, 512),
    ...(reasoningEffort !== undefined && { reasoningEffort: field(reasoningEffort) }) }
}

function selectedWorkspaces(value: unknown, availableIds: string[]): string[] {
  check(Array.isArray(value), 'invalid_input')
  const available = new Set(availableIds)
  const ids = [...new Set(value)]
  for (const id of ids) {
    check(field(id) === id, 'invalid_input')
    check(available.has(id), 'workspace_unavailable')
  }
  return ids
}

// Apply only the choices edited in this window. Other grants may have
// changed independently or belong to temporarily unavailable workspaces.
export function changeGrants(current: string[], changes: unknown, available: Set<string>, error = 'invalid_input') {
  check(changes && typeof changes === 'object' && !Array.isArray(changes), 'invalid_input')
  const { add, remove } = changes as Record<string, unknown>
  check(Array.isArray(add) && Array.isArray(remove), 'invalid_input')
  const removed = new Set(remove)
  check(add.every(id => !removed.has(id)), 'invalid_input')
  check([...add, ...remove].every(id => available.has(id)), error)
  return [...new Set([...current.filter(id => !removed.has(id)), ...add])]
}

export function crewTag(value: unknown) {
  check(typeof value === 'string' && !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value), 'invalid_input')
  const tag = field(value).normalize('NFKC').trim().replace(/^[#\s]+/u, '').replace(/\s+/gu, ' ')
  check(tag && [...tag].length <= 32 && redact(tag) === tag, 'invalid_input')
  return tag
}

function tags(value: unknown, group: boolean, previous?: string[]) {
  check(Array.isArray(value) && value.length <= 24, 'invalid_input')
  const unique = new Map<string, string>()
  for (const item of value) {
    const tag = crewTag(item)
    if (!unique.has(tag.toLowerCase())) unique.set(tag.toLowerCase(), tag)
  }
  const result = [...unique.values()]
  // Profile edits may carry an unchanged list from before the three-tag limit.
  if (!group && result.length > 3)
    check(previous?.length === result.length && result.every((tag, i) => tag === previous[i]), 'invalid_input')
  return result
}

export function content(value: unknown, max: number) {
  check(typeof value === 'string' && value.length <= max && !/[\0\p{Cs}]/u.test(value), 'invalid_input')
  const clean = redact(value.replace(/\r\n?/g, '\n'))
  check(clean.length <= max, 'invalid_input')
  return clean
}

function positive(n: number, max = Number.MAX_SAFE_INTEGER) {
  check(Number.isSafeInteger(n) && n > 0 && n <= max, 'invalid_input')
  return n
}

function message(row: Record<string, unknown>): CrewMessage {
  return {
    id: Number(row.id), room: String(row.room), sender: String(row.sender), text: String(row.text), at: Number(row.at),
    ...(row.viaMain ? { viaMain: true as const } : {}),
    ...(row.taskId ? { taskId: String(row.taskId) } : {}),
    ...(row.replyTo ? { replyTo: Number(row.replyTo) } : {}),
    ...(row.referenceSessionId ? { referenceSessionId: String(row.referenceSessionId) } : {}),
    ...(row.imageCount ? { imageCount: Number(row.imageCount) } : {}),
  }
}

function fileOperation<T>(work: () => T): T {
  try { return work() } catch { throw Error('unavailable') }
}

// The original CoBot thread stays in DSH. Only separately created DMs and
// groups have a room here. Each room owns one independent Markdown note.
export class CrewStore {
  readonly state: State
  private get db() { return this.state.db }

  constructor(state: State) {
    this.state = state
    state.db.exec(`
      CREATE TABLE IF NOT EXISTS ovbot_crew_rooms (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL, nameKey TEXT UNIQUE NOT NULL, created INTEGER NOT NULL, data TEXT NOT NULL
      );
      UPDATE ovbot_crew_rooms SET data=json_remove(data, '$.lead', '$.mode')
        WHERE kind='group' AND (json_type(data, '$.lead') IS NOT NULL OR json_type(data, '$.mode') IS NOT NULL);
      CREATE TABLE IF NOT EXISTS ovbot_crew_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT, room TEXT NOT NULL REFERENCES ovbot_crew_rooms(id) ON DELETE CASCADE,
        sender TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL, taskId TEXT UNIQUE
      );
      CREATE INDEX IF NOT EXISTS ovbot_crew_history ON ovbot_crew_messages(room, id);
      CREATE TABLE IF NOT EXISTS ovbot_crew_sources (
        message INTEGER PRIMARY KEY REFERENCES ovbot_crew_messages(id) ON DELETE CASCADE, origins TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS ovbot_crew_assignments (
        message INTEGER PRIMARY KEY REFERENCES ovbot_crew_messages(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS ovbot_crew_images (
        message INTEGER PRIMARY KEY REFERENCES ovbot_crew_messages(id) ON DELETE CASCADE, blocks TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS ovbot_crew_replies (
        message INTEGER PRIMARY KEY REFERENCES ovbot_crew_messages(id) ON DELETE CASCADE,
        request INTEGER NOT NULL REFERENCES ovbot_crew_messages(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS ovbot_crew_by_request ON ovbot_crew_replies(request, message);
      CREATE TABLE IF NOT EXISTS ovbot_crew_references (
        message INTEGER PRIMARY KEY REFERENCES ovbot_crew_messages(id) ON DELETE CASCADE,
        request INTEGER NOT NULL REFERENCES ovbot_crew_messages(id) ON DELETE CASCADE, sessionId TEXT
      );
    `)
    if (!state.db.prepare("SELECT 1 FROM pragma_table_info('ovbot_crew_references') WHERE name='sessionId'").get())
      state.db.exec('ALTER TABLE ovbot_crew_references ADD COLUMN sessionId TEXT')
  }

  private list(kind: 'bot' | 'group') {
    return this.db.prepare('SELECT data FROM ovbot_crew_rooms WHERE kind=? ORDER BY rowid').all(kind)
      .map(row => {
        const data = JSON.parse(String(row.data))
        delete data.personalMemory // Obsolete per-bot setting from preview builds.
        return data
      })
  }

  nickname() {
    return this.state.get<string | undefined>('mainNickname', undefined)
  }

  private mainName() {
    return this.nickname() || 'OpenVulcan Bot'
  }

  renameMain(value: unknown, previous: unknown) {
    this.state.write(() => {
      check(previous === (this.nickname() ?? ''), 'conflict')
      const name = value === '' ? '' : field(value, 32).replace(/ +/g, ' ')
      const nameKey = key(name)
      check(!badName.test(name) && !nameKey.includes('@') && redact(name) === name, 'invalid_input')
      check(!reserved.includes(nameKey) &&
        !this.db.prepare('SELECT 1 FROM ovbot_crew_rooms WHERE nameKey=?').get(nameKey || key('OpenVulcan Bot')), 'conflict')
      this.state.set('mainNickname', name || undefined)
    })
  }

  name(room: string) {
    const row = this.db.prepare("SELECT json_extract(data,'$.name') AS name FROM ovbot_crew_rooms WHERE id=?").get(room)
    return row && String(row.name)
  }

  bots(mainWorkspaces?: string[]): CrewBot[] {
    const allowed = mainGrants(this.state)
    return [{ id: 'cobot', name: this.mainName(), role: '', instructions: '', avatar: 0, access: 'work',
      ...(mainWorkspaces && { workspaceIds: mainWorkspaces }) }, ...this.list('bot').map(bot => effectiveGrants(bot, allowed))]
  }

  groups(): CrewGroup[] {
    return this.list('group')
  }

  private room(id: unknown): CrewBot | CrewGroup {
    check(typeof id === 'string' && roomId.test(id), 'invalid_input')
    const row = this.db.prepare('SELECT data FROM ovbot_crew_rooms WHERE id=?').get(id)
    check(row)
    return JSON.parse(String(row.data))
  }

  private save<T extends CrewBot | CrewGroup>(input: unknown, kind: 'bot' | 'group',
    build: (data: Record<string, unknown>, id: string, name: string) => T): T {
    check(input && typeof input === 'object' && !Array.isArray(input), 'invalid_input')
    const data = input as Record<string, unknown>
    return this.state.write(() => {
      const old = data.id === undefined ? undefined : this.room(data.id)
      check(!old || ('members' in old) === (kind === 'group'), 'invalid_input')
      const id = old?.id ?? randomUUID()
      const values: Record<string, unknown> = { ...old, ...data }
      const name = field(values.name, 32).replace(/ +/g, ' ')
      const nameKey = key(name)
      check(!badName.test(name) && !nameKey.includes('@') && redact(name) === name, 'invalid_input')
      check(!reserved.includes(nameKey) && nameKey !== key('OpenVulcan Bot') && nameKey !== key(this.mainName()) &&
        !this.db.prepare('SELECT 1 FROM ovbot_crew_rooms WHERE nameKey=? AND id<>?').get(nameKey, id), 'conflict')
      const room = build(values, id, name)
      // Never trust grant provenance from a client profile payload.
      // 转授权来源只读取已保存的记录，忽略客户端提交的来源字段。
      if (!('members' in room) && old && !('members' in old) && old.delegatedWorkspaceIds?.length) {
        room.delegatedWorkspaceIds = old.delegatedWorkspaceIds.filter(id => room.workspaceIds?.includes(id))
      }
      if (values.tags !== undefined) room.tags = tags(values.tags, kind === 'group', old?.tags)
      if (old?.pinned !== undefined) room.pinned = old.pinned
      if (old && 'members' in old && 'members' in room && old.members.some(member => !room.members.includes(member)))
        this.invalidateContext(id)
      this.db.prepare('INSERT INTO ovbot_crew_rooms VALUES (?,?,?,?,?) ' +
        'ON CONFLICT(id) DO UPDATE SET nameKey=excluded.nameKey, data=excluded.data')
        .run(id, kind, nameKey, Date.now(), JSON.stringify(room))
      return room
    })
  }

  // Read the latest room in the transaction. A sidebar edit must never
  // overwrite settings, membership, or permissions from another window.
  organize(id: string, action: 'tags' | 'pin', value: unknown) {
    this.state.write(() => {
      const room = this.room(id)
      if (action === 'tags') room.tags = tags(value, 'members' in room, room.tags)
      else {
        check(typeof value === 'boolean', 'invalid_input')
        room.pinned = value
      }
      this.db.prepare('UPDATE ovbot_crew_rooms SET data=? WHERE id=?').run(JSON.stringify(room), id)
    })
  }

  grantFromMain(id: string, workspace: string) {
    return this.state.write(() => {
      check(mainGrants(this.state).has(workspace), 'workspace_unavailable')
      const bot = this.room(id)
      check(!('members' in bot), 'member_unavailable')
      if (botAllows(bot, workspace)) return false
      bot.workspaceIds = [...(bot.workspaceIds ?? []), workspace]
      bot.delegatedWorkspaceIds = [...(bot.delegatedWorkspaceIds ?? []), workspace]
      bot.access = 'work'
      this.db.prepare('UPDATE ovbot_crew_rooms SET data=? WHERE id=?').run(JSON.stringify(bot), id)
      return true
    })
  }

  setWorkspaces(id: string, workspaceIds: unknown, availableIds: string[], changes?: unknown) {
    return this.state.write(() => {
      const bot = this.room(id)
      check(!('members' in bot), 'invalid_input')
      const previous = bot.workspaceIds ?? []
      check(changes === undefined || workspaceIds === undefined, 'invalid_input')
      bot.workspaceIds = changes === undefined ? selectedWorkspaces(workspaceIds, availableIds)
        : changeGrants(previous, changes, new Set(availableIds), 'workspace_unavailable')
      if (bot.delegatedWorkspaceIds?.length)
        bot.delegatedWorkspaceIds = bot.delegatedWorkspaceIds.filter(id => bot.workspaceIds?.includes(id))
      bot.access = bot.workspaceIds.length ? 'work' : 'chat'
      this.db.prepare('UPDATE ovbot_crew_rooms SET data=? WHERE id=?').run(JSON.stringify(bot), id)
      return previous.some(workspace => !botAllows(bot, workspace))
    })
  }

  // Keep skill choices out of the shared bot directory and profile updates.
  skillIds(id: string) {
    return this.state.get<string[]>('crewSkills:' + id, [])
  }

  pinnedSkills(id: string) {
    const allowed = new Set(this.skillIds(id))
    return this.state.get<string[]>('crewPinnedSkills:' + id, []).filter(key => allowed.has(key))
  }

  setSkills(id: string, ids: string[], pinned = this.pinnedSkills(id)) {
    saveSkillIds(this.state, 'crewPinnedSkills:' + id, [...new Set(pinned.filter(key => ids.includes(key)))])
    saveSkillIds(this.state, 'crewSkills:' + id, ids)
  }

  saveBot(input: unknown, availableIds: string[] = []): CrewBot {
    return this.save(input, 'bot', ({ avatar = memberPortrait(), workspaceIds = [], role = '', instructions = '', model, privateBot = false, petMuted = false }, id, name) => {
      // A profile-only edit keeps the grants most recently saved by any window.
      check(typeof privateBot === 'boolean', 'invalid_input')
      if (privateBot) check(!this.groups().some(g => g.members.includes(id)), 'conflict')
      const changes = input as Record<string, unknown>
      if (changes.id && changes.avatar !== undefined) this.state.set(portraitKey(id), undefined)
      if (changes.workspaceIds !== undefined) workspaceIds = selectedWorkspaces(changes.workspaceIds, availableIds)
      else if (changes.access === 'chat') workspaceIds = []
      check(typeof avatar === 'number' && typeof petMuted === 'boolean' && Array.isArray(workspaceIds), 'invalid_input')
      const access = workspaceIds.length ? 'work' : 'chat'
      check(changes.access === undefined || changes.access === access, 'invalid_input')
      return { id, name, avatar: positive(avatar, Math.max(...portraitIds)), access, workspaceIds, role: content(role, 120).trim(),
        instructions: content(instructions, 2400).trim(), ...(model != null && { model: crewModel(model) }),
        ...(privateBot && { privateBot }), ...(petMuted && { petMuted }) }
    })
  }

  saveGroup(input: unknown): CrewGroup {
    return this.save(input, 'group', ({ members, goal = '' }, id, name) => {
      check(Array.isArray(members) && members.length >= 2 && members.length <= 6 &&
        new Set(members).size === members.length, 'invalid_input')
      const known = new Set(this.bots().filter(bot => !bot.privateBot).map(bot => bot.id))
      check([...members].every(member => known.has(member)), 'invalid_input')
      return { id, name, members: [...members], goal: content(goal, 1200).trim() }
    })
  }

  // Capture the file identity before committing a deletion. A retry after a
  // crash must never unlink a replacement supplied by the owner.
  noteIdentity(id: string) {
    check(roomId.test(id), 'invalid_input')
    return fileOperation(() => {
      const folder = join(directory(this.state.directory), 'crew')
      const parent = lstatSync(folder, { throwIfNoEntry: false })
      if (!parent) return
      check(parent.isDirectory())
      const stat = lstatSync(join(folder, id + '.md'), { bigint: true, throwIfNoEntry: false })
      if (!stat) return
      check(stat.isFile() && stat.nlink === 1n)
      return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('/')
    })
  }

  removeNote(id: string, identity: string) {
    const current = this.noteIdentity(id)
    if (!current) return true
    if (current !== identity) return false
    fileOperation(() => unlinkSync(this.notePath(id)))
    return true
  }

  remove(id: string, deferNote = false) {
    this.state.write(() => {
      this.room(id)
      check(!this.groups().some(group => group.members.includes(id)), 'conflict')
      const note = deferNote ? undefined : this.noteIdentity(id)
      this.db.prepare('DELETE FROM ovbot_crew_rooms WHERE id=?').run(id)
      this.clearSettings(id)
      if (note) check(this.removeNote(id, note))
    })
  }

  clearSettings(id: string) {
    check(roomId.test(id), 'invalid_input')
    this.invalidateContext(id)
    this.state.set(portraitKey(id), undefined)
    this.state.set('crewStages:' + id, undefined)
    this.state.set('crewManaged:' + id, undefined)
    this.state.set('crewReceipts:' + id, undefined)
    this.state.set('crewUnread:' + id, undefined)
    this.state.set('crewPaused:' + id, undefined)
    this.state.set('crewSkills:' + id, undefined)
    this.state.set('crewPinnedSkills:' + id, undefined)
    setDispatchPolicy(this.state, id, null)
  }

  private taskRoom(task: string) {
    if (this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='ovbot_task_rooms'").get())
      return this.db.prepare('SELECT room FROM ovbot_task_rooms WHERE taskId=?').get(task)?.room
  }

  private checkTask(room: string, task: string) {
    const owner = this.taskRoom(task)
    check(owner)
    check(owner === room, 'conflict')
  }

  taskRequest(room: string, taskId: string) {
    const row = this.db.prepare("SELECT * FROM ovbot_crew_messages WHERE room=? AND taskId=? AND sender='user'")
      .get(room, taskId)
    return row && message(row)
  }

  // A historical message can outlive the referenced task or its mapping.
  private visibleMessage = (row: Record<string, unknown>) => {
    const item = message(row)
    if (item.taskId && this.taskRoom(item.taskId) !== item.room) delete item.taskId
    return item
  }

  assignFromMain(room: string, text: string, task: string, path: string) {
    this.state.write(() => {
      const message = this.append(room, 'user', text, task, [path])
      this.db.prepare('INSERT OR IGNORE INTO ovbot_crew_assignments(message) VALUES (?)').run(message.id)
    })
  }

  // Commit a small receipt alongside the message or queue entry, never its contents.
  // 回执与消息或排队记录在同一事务落库，只保存摘要。旧客户端未提供请求 ID 时仍可发送。
  acceptSend(room: string, requestId: unknown, payload: unknown, submit: () => SendResult): SendResult {
    if (requestId === undefined) return submit()
    const id = digest(field(requestId, 128))
    const signature = digest(JSON.stringify(payload))
    const key = 'crewReceipts:' + room
    return this.state.write(() => {
      this.room(room)
      const receipts = this.state.get<SendReceipt[]>(key, [])
      const previous = receipts.find(item => item.id === id)
      if (previous) {
        check(previous.signature === signature, 'conflict')
        return previous.result
      }
      const result = submit()
      receipts.push({ id, signature, result })
      this.state.set(key, receipts.slice(-receiptLimit))
      return result
    })
  }

  publishMain() {
    // The main chat uses the DSH journal, so its receipt is a publication time, not a crew message ID.
    // 主助手走 DSH 日志，使用递增的发布时间作为回执。升级前只有时间的旧记录不重放。
    return this.state.write(() => {
      const at = Math.max(Date.now(), this.state.get('cobotLatest', 0) + 1)
      this.state.set('cobotLatest', at)
      this.state.set('crewUnread:cobot', at)
      return at
    })
  }

  unread(room: string) {
    const id = this.state.get<number>('crewUnread:' + room, 0)
    if (room === 'cobot') return id || undefined
    return id && this.db.prepare('SELECT 1 FROM ovbot_crew_messages WHERE id=? AND room=?').get(id, room) ? id : undefined
  }

  markRead(room: string, id: number) {
    this.state.write(() => {
      if (room !== 'cobot') this.room(room)
      // An older page must never acknowledge a newer incoming reply.
      // 较早的页面回执不能清掉后到的新回复。
      if (this.unread(room) === positive(id)) this.state.set('crewUnread:' + room, undefined)
    })
  }

  append(room: string, sender: string, text: string, taskId?: string, origins?: string[], images?: ImageBlock[],
    replyTo?: number, referenceSessionId?: string): CrewMessage {
    const clean = content(text, 24000).trim()
    check(images?.length ? sender === 'user' && !taskId : clean, 'invalid_input')
    return this.state.write(() => {
      const target = this.room(room)
      check(sender === 'user' || sender === 'reminder' ||
        ('members' in target ? target.members.includes(sender) : sender === room || sender === 'cobot'), 'invalid_input')
      if (replyTo !== undefined) {
        check(!taskId && (sender === room || sender === 'user') && this.db.prepare(
          "SELECT 1 FROM ovbot_crew_messages WHERE id=? AND room=? AND sender='user'"
        ).get(positive(replyTo), room), 'conflict')
      }
      if (taskId !== undefined) {
        check(sender === 'user' && field(taskId) === taskId, 'invalid_input')
        this.checkTask(room, taskId)
        const prior = this.db.prepare('SELECT * FROM ovbot_crew_messages WHERE taskId=?').get(taskId)
        if (prior) {
          check(prior.room === room, 'conflict')
          return message(prior)
        }
      }
      const result = this.db.prepare('INSERT INTO ovbot_crew_messages(room,sender,text,at,taskId) VALUES (?,?,?,?,?) RETURNING *')
        .get(room, sender, clean, Date.now(), taskId ?? null)
      check(result)
      if (sender !== 'user' && (sender === room || 'members' in target || sender === 'reminder'))
        this.state.set('crewUnread:' + room, Number(result.id))
      if (origins?.length) this.db.prepare('INSERT INTO ovbot_crew_sources VALUES (?,?)')
        .run(result.id, JSON.stringify(origins))
      if (images?.length) this.db.prepare('INSERT INTO ovbot_crew_images VALUES (?,?)')
        .run(result.id, JSON.stringify(images))
      // A user can quote a task just to ask about it. Only bindFollowUp
      // promotes that message to instructions for the project.
      if (replyTo !== undefined) {
        if (sender === 'user') this.db.prepare('INSERT INTO ovbot_crew_references(message,request,sessionId) VALUES (?,?,?)')
          .run(result.id, replyTo, referenceSessionId ?? null)
        else this.db.prepare('INSERT INTO ovbot_crew_replies VALUES (?,?)').run(result.id, replyTo)
      }
      return message({ ...result, imageCount: images?.length, replyTo, referenceSessionId })
    })
  }

  images(room: string, id: number): ImageBlock[] {
    const row = this.db.prepare(`SELECT i.blocks FROM ovbot_crew_images i JOIN ovbot_crew_messages m
      ON m.id=i.message WHERE m.room=? AND m.id=?`).get(room, positive(id))
    check(row, 'image_unavailable')
    return JSON.parse(String(row.blocks))
  }

  // Keep delivered messages visible to the owner, but only reuse external
  // evidence in a model request while the speaker still has its grants.
  origins(id: number): string[] {
    const row = this.db.prepare('SELECT origins FROM ovbot_crew_sources WHERE message=?').get(id)
    return row ? JSON.parse(String(row.origins)) : []
  }

  attachTask(room: string, id: number, task: string) {
    this.state.write(() => {
      this.checkTask(room, task)
      check(this.db.prepare(`UPDATE ovbot_crew_messages SET taskId=? WHERE room=? AND id=? AND sender='user'
        AND (taskId IS NULL OR taskId=?)`).run(task, room, id, task).changes, 'conflict')
    })
  }

  detachTask(room: string, task: string, messageId?: number) {
    if (messageId) this.db.prepare('UPDATE ovbot_crew_messages SET taskId=NULL WHERE room=? AND id=? AND taskId=?')
      .run(room, messageId, task)
    else this.state.write(() => {
      if (this.db.prepare('DELETE FROM ovbot_crew_messages WHERE room=? AND taskId=?').run(room, task).changes)
        this.invalidateContext(room)
    })
  }

  private invalidateContext(room: string) {
    check(roomId.test(room), 'invalid_input')
    this.db.prepare("DELETE FROM settings WHERE key GLOB ?").run('crewContext:' + room + ':*')
    this.state.set('crewRevision:' + room, randomUUID())
  }

  contextPage(room: string, before = Number.MAX_SAFE_INTEGER, after = 0) {
    return this.db.prepare(`SELECT m.*, a.message AS viaMain, s.origins, coalesce(r.request,q.request) AS replyTo
      FROM ovbot_crew_messages m
      LEFT JOIN ovbot_crew_sources s ON s.message=m.id
      LEFT JOIN ovbot_crew_assignments a ON a.message=m.id
      LEFT JOIN ovbot_crew_replies r ON r.message=m.id
      LEFT JOIN ovbot_crew_references q ON q.message=m.id
      WHERE m.room=? AND m.id<? AND m.id>? ORDER BY m.id DESC LIMIT 128`)
      .all(room, before, after).map(row => ({ message: this.visibleMessage(row),
        sources: row.origins ? JSON.parse(String(row.origins)) as string[] : [] }))
  }

  messages(room: string, limit: number, before?: number): CrewMessage[] {
    this.room(room)
    return this.db.prepare(`SELECT m.*, a.message AS viaMain, json_array_length(i.blocks) AS imageCount, u.id AS replyTo, q.sessionId AS referenceSessionId
      FROM ovbot_crew_messages m
      LEFT JOIN ovbot_crew_assignments a ON a.message=m.id
      LEFT JOIN ovbot_crew_replies r ON r.message=m.id
      LEFT JOIN ovbot_crew_references q ON q.message=m.id
      LEFT JOIN ovbot_crew_messages u ON u.id=coalesce(r.request,q.request) AND u.room=m.room AND u.sender='user'
      LEFT JOIN ovbot_crew_images i ON i.message=m.id WHERE m.room=? AND m.id<? ORDER BY m.id DESC LIMIT ?`)
      .all(room, before === undefined ? Number.MAX_SAFE_INTEGER : positive(before), positive(limit, 200))
      .reverse().map(this.visibleMessage)
  }

  // Only explicit owner additions to this assignment are follow-up instructions.
  bindFollowUp(room: string, request: number, addition: number) {
    check(this.db.prepare(`INSERT INTO ovbot_crew_replies(message,request)
      SELECT m.id,u.id FROM ovbot_crew_messages m JOIN ovbot_crew_messages u ON m.room=u.room
      WHERE m.room=? AND m.id=? AND u.id=? AND m.id>u.id AND m.sender='user' AND u.sender='user'
        AND u.taskId IS NOT NULL AND m.taskId IS NULL
        AND NOT EXISTS (SELECT 1 FROM ovbot_crew_references WHERE message=m.id AND request<>u.id)
        AND NOT EXISTS
          (SELECT 1 FROM ovbot_crew_replies WHERE message=m.id)`).run(room, addition, request).changes, 'conflict')
  }

  taskOrigins(room: string, request: number) {
    const rows = this.db.prepare(`SELECT s.origins FROM ovbot_crew_sources s JOIN ovbot_crew_messages m ON m.id=s.message
      WHERE m.room=? AND m.sender='user' AND (m.id=? OR m.id IN
        (SELECT message FROM ovbot_crew_replies WHERE request=?))`).all(room, request, request)
    return [...new Set(rows.flatMap(row => JSON.parse(String(row.origins)) as string[]))]
  }

  supplements(room: string, request: number, refs?: Map<string, string>) {
    return this.db.prepare(`SELECT m.text,q.sessionId FROM ovbot_crew_replies r JOIN ovbot_crew_messages m ON m.id=r.message
      LEFT JOIN ovbot_crew_references q ON q.message=m.id
      JOIN ovbot_crew_messages u ON u.id=r.request AND u.room=m.room AND u.sender='user'
      WHERE r.request=? AND m.room=? AND m.sender='user' ORDER BY m.id`)
      .all(request, room).map(row => {
        const ref = row.sessionId && refs?.get(String(row.sessionId))
        return ref ? '[' + ref + '] ' + row.text : String(row.text)
      })
  }

  search(room: string, query: string, before?: number, offset = 0): CrewMessage[] {
    this.room(room)
    return this.db.prepare(`SELECT m.*, a.message AS viaMain FROM ovbot_crew_messages m
      LEFT JOIN ovbot_crew_assignments a ON a.message=m.id WHERE m.room=? AND m.id<?
      AND instr(lower(m.text), lower(?)) > 0 ORDER BY m.id DESC LIMIT ? OFFSET ?`)
      .all(room, before ?? Number.MAX_SAFE_INTEGER, query, searchPageSize, offset).reverse().map(this.visibleMessage)
  }

  recent(limit?: number): (CrewMessage & { unread: boolean })[] {
    // Fetch just a preview per room, including new rooms without messages.
    // SQLite counts code points so the preview never splits a surrogate pair.
    return this.db.prepare(`
      SELECT coalesce(m.id,0) AS id, r.id AS room, coalesce(m.sender,'') AS sender,
        coalesce(substr(m.text,1,120),'') AS text, coalesce(m.at,r.created) AS at, m.taskId, json_array_length(i.blocks) AS imageCount,
        u.id AS unreadId
      FROM ovbot_crew_rooms r
      LEFT JOIN settings s ON s.key='crewUnread:' || r.id
      LEFT JOIN ovbot_crew_messages u ON u.id=CAST(s.value AS INTEGER) AND u.room=r.id
      LEFT JOIN ovbot_crew_messages m ON m.id=(SELECT max(id) FROM ovbot_crew_messages WHERE room=r.id)
      LEFT JOIN ovbot_crew_images i ON i.message=m.id
      ORDER BY coalesce(json_extract(r.data, '$.pinned'),0) DESC, at DESC, id DESC, r.rowid DESC
      LIMIT ?`).all(limit === undefined ? -1 : positive(limit)).map(row => ({ ...this.visibleMessage(row), unread: !!row.unreadId }))
  }

  removeMessage(room: string, id: number) {
    this.state.write(() => {
      this.room(room)
      check(this.db.prepare('DELETE FROM ovbot_crew_messages WHERE room=? AND id=?').run(room, positive(id)).changes)
      this.invalidateContext(room)
    })
  }

  private notePath(room: string) {
    return fileOperation(() => join(directory(this.state.directory, 'crew'), room + '.md'))
  }

  // Browsing an empty room must not create its note or the crew directory.
  private savedNote(room: string) {
    check(roomId.test(room))
    const folder = join(directory(this.state.directory), 'crew')
    const parent = lstatSync(folder, { throwIfNoEntry: false })
    if (!parent) return
    check(parent.isDirectory())
    const path = join(folder, room + '.md')
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (!stat) return
    check(stat.isFile() && stat.nlink === 1 && stat.size <= noteLimit * 4)
    return stat.size ? path : undefined
  }

  memories(query: unknown = '') {
    check(typeof query === 'string' && query.length <= 512, 'invalid_input')
    const needle = query.trim().toLowerCase()
    const rooms = this.db.prepare(`
      SELECT id, kind, json_extract(data, '$.name') AS name
      FROM ovbot_crew_rooms WHERE json_valid(data) ORDER BY kind, rowid`).all()
    return rooms.flatMap(room => {
      const id = String(room.id), name = String(room.name)
      const row = { id, name, group: room.kind === 'group' }
      const byName = !needle || name.toLowerCase().includes(needle)
      try {
        const path = this.savedNote(id)
        if (!byName && (!path || !content(readText(path) ?? '', noteLimit).toLowerCase().includes(needle))) return []
        return [{ ...row, saved: !!path }]
      } catch {
        return byName ? [{ ...row, saved: false, unavailable: true }] : []
      }
    })
  }

  memory(room: string) {
    const target = this.room(room)
    const note = fileOperation(() => {
      const path = this.savedNote(room)
      const raw = path ? readText(path) ?? '' : ''
      return { text: content(raw, noteLimit), version: digest(room + '\n' + raw) }
    })
    return { name: target.name, group: 'members' in target, note }
  }

  note(room: string) {
    return this.memory(room).note
  }

  saveNote(room: string, text: string, version: string) {
    const clean = content(text, noteLimit)
    this.state.write(() => {
      check(this.note(room).version === version, 'conflict')
      const path = this.notePath(room)
      fileOperation(() => writeText(path, clean))
      this.state.set('crewManaged:' + room, undefined)
    })
  }
}
