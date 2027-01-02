import { check, field } from './cobot-ledger.ts'
import { digest } from './domain.ts'
import { redact } from './redact.ts'
import type { State } from './state.ts'
import type { CrewGroup } from './cobot-crew-store.ts'

type Args = Record<string, unknown>
type Review = { reviewer?: string; stage: number; at: number; action: 'accept' | 'rework' | 'revise'; note: string; message?: number }
type Plan = { owners?: string[]; reviewer?: string; revision: number; stages: string[]; active: number; after: number; reviews: Review[] }
const planKey = (id: string) => 'crewStages:' + id
export function planOf(state: State, id: string) {
  return state.get<Plan | undefined>(planKey(id), undefined)
}

export function stageBrief(state: State, id: string) {
  const plan = planOf(state, id)
  if (!plan) return
  const { active, stages, reviews } = plan
  const last = reviews.at(-1)
  return { owner: plan.owners?.[active], current: stages[active], accepted: active, total: stages.length,
    repair: last?.action === 'rework' ? last.note : undefined }
}

export function stageDraft(raw: unknown, group: CrewGroup) {
  const draft = JSON.parse(field(raw, 8000))
  check(Array.isArray(draft) && draft.length > 0 && draft.length <= 12, 'invalid_input')
  const stages = draft.map(row => {
    const text = field(row?.requirement, 320)
    check(!/[\r\n]/.test(text) && redact(text) === text && group.members.includes(row.owner), 'invalid_input')
    return { text, owner: row.owner as string }
  })
  const note = stages.map(row => row.text).join('\n')
  check(note.length <= 3000, 'invalid_input')
  return { note, owners: stages.map(row => row.owner) }
}

// Bind manual and automatic reviews to the same group and plan revision.
// 阶段只由用户验收，证据必须属于本群本阶段，返工后不得重复使用旧回复。
export function reviewStage(state: State, group: CrewGroup, args: Args, reviewer?: string): Plan {
  return state.write(() => {
    const { id } = group
    const prior = planOf(state, id)
    check(args.revision === (prior?.revision ?? 0), 'conflict')
    const revision = (prior?.revision ?? 0) + 1
    const after = Number(state.db.prepare('SELECT max(id) AS id FROM ovbot_crew_messages WHERE room=?').get(id)?.id ?? 0)
    const { decision } = args
    let next: Plan
    if (decision === 'plan') {
      check(!prior || prior.active === prior.stages.length, 'conflict')
      const stages = field(args.note, 3000).split(/\r?\n/).map(s => s.trim()).filter(Boolean)
      check(stages.length <= 12 && stages.every(s => s.length <= 320 && s === redact(s)), 'invalid_input')
      const { owners, reviewer } = args
      if (owners !== undefined) {
        check(Array.isArray(owners) && owners.length === stages.length &&
          owners.every(id => typeof id === 'string' && group.members.includes(id)), 'invalid_input')
        if (reviewer !== undefined) check(typeof reviewer === 'string' && group.members.includes(reviewer) &&
          !owners.includes(reviewer), 'invalid_input')
      }
      next = { revision, stages, active: 0, reviews: [], after,
        ...(owners && { owners, reviewer: reviewer as string | undefined }) }
    } else {
      check(prior && prior.active < prior.stages.length, 'conflict')
      check(decision === 'accept' || decision === 'rework' || decision === 'revise', 'invalid_input')
      const note = field(args.note, 320)
      check(redact(note) === note, 'invalid_input')
      const review: Review = { stage: prior.active, at: Date.now(), action: decision, note }
      if (reviewer) {
        check(reviewer === prior.reviewer && group.members.includes(reviewer) && reviewer !== prior.owners?.[prior.active], 'conflict')
        review.reviewer = reviewer
      }
      if (decision === 'accept') {
        const message = args.message
        check(typeof message === 'number' && Number.isSafeInteger(message) && message > prior.after, 'conflict')
        const row = state.db.prepare('SELECT sender FROM ovbot_crew_messages WHERE room=? AND id=? AND length(text)>0').get(id, message)
        check(row && group.members.includes(String(row.sender)), 'conflict')
        const owner = prior.owners?.[prior.active]
        check(!owner || !group.members.includes(owner) || owner === row.sender, 'conflict')
        review.message = message
      }
      const stages = [...prior.stages]
      if (decision === 'revise') stages[prior.active] = note
      next = { ...prior, revision, stages, active: prior.active + Number(decision === 'accept'), after,
        reviews: [...prior.reviews, review].slice(-100) }
    }
    state.set(planKey(id), next)
    return next
  })
}

const limits = { name: 32, role: 120, instructions: 2400 }
export function profilePreview(raw: string) {
  let data
  try { data = JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '')) } catch { throw Error('invalid_input') }
  check(data && typeof data === 'object' && !Array.isArray(data), 'invalid_input')
  const changes: Record<string, string> = {}
  for (const [key, value] of Object.entries(data)) {
    check(Object.hasOwn(limits, key), 'invalid_input')
    const text = field(value, limits[key as keyof typeof limits])
    check(text === redact(text) && (key !== 'name' || !/[@＠\r\n]/.test(text)), 'invalid_input')
    changes[key] = text
  }
  check(Object.keys(changes).length, 'invalid_input')
  return changes
}

// A vault has no filesystem path or workspace grant. Removing the room seals its namespace.
// 私有文件按不可复用的房间 ID 隔离，删除后封存，不向宿主工作区映射路径。
type File = { name: string; text: string; revision: string }
export function vault(state: State, room: string, args: Args, write: boolean) {
  return state.write(() => {
    const record = state.db.prepare("SELECT data FROM ovbot_crew_rooms WHERE id=? AND kind='bot'").get(room)
    check(record && JSON.parse(String(record.data)).privateBot === true, 'unavailable')
    const key = 'crewVault:' + room
    const files = state.get<File[]>(key, [])
    if (args.action === 'list') return files.map(({ name, revision, text }) => ({ name, revision, size: text.length }))
    const name = field(args.name, 80).normalize('NFC')
    check(name === redact(name), 'invalid_input')
    check(/^[\p{L}\p{N}_ -][\p{L}\p{N}_ .-]*\.(?:txt|md|json|csv)$/iu.test(name), 'invalid_input')
    const file = files.find(f => f.name === name)
    if (args.action === 'read') { check(file); return file }
    check(write && args.action === 'write', 'read_only')
    check((file?.revision ?? 'new') === args.revision, 'conflict')
    const text = field(args.text, 12000)
    check(text === redact(text) && (!!file || files.length < 32), 'invalid_input')
    const revision = digest(JSON.stringify([room, name, args.revision, text]))
    state.set(key, [...files.filter(f => f.name !== name), { name, text, revision }])
    return { name, revision }
  })
}
