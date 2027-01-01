import { randomUUID } from 'node:crypto'
import type { CrewStore } from './cobot-crew-store.ts'
import { check, field } from './cobot-ledger.ts'
import type { Args } from './cobot-schedule.ts'
import type { ProjectMemory } from './service.ts'
import { portraitId, portraitIds, portraitKey } from './portrait-ids.ts'

type Portrait = { revision: string; image?: string; preset?: number }
type Renderer = {
  list(): Promise<{ id: string; label: string }[]>
  generate(id: string, prompt: string, signal: AbortSignal, check: () => void, botKind: 'botMain' | 'botAgent'): Promise<string>
}

export function crewPortraits(memory: ProjectMemory, store: CrewStore, open: () => boolean) {
  const { state } = memory
  const pending = new Set<string>()
  const lifetime = 15 * 60_000
  const drafts = new Map<string, { token: string; image: string; revision: string; expires: number }>()
  const renderer = (): Renderer | undefined => memory.ctx.get('openvulcanBotPortraits')
  return async (args: Args, signal: AbortSignal): Promise<Record<string, unknown>> => {
    const id = field(args.room)
    function bot() {
      const current = store.bots().find(b => b.id === id)
      check(current, 'invalid_input')
      return current
    }
    const { name, role, avatar } = bot()
    const key = portraitKey(id)
    const read = () => state.get<Portrait>(key, { revision: String(avatar), preset: portraitId(avatar) })
    if (args.action === 'portrait') return { portrait: read() }
    function guard() {
      signal.throwIfAborted()
      check(open() && memory.writable(), 'read_only')
      const current = bot()
      check(current.name === name && current.role === role && current.avatar === avatar &&
        read().revision === args.revision, 'conflict')
    }
    const previous = drafts.get(id)
    if (previous && (previous.revision !== read().revision || previous.expires <= Date.now())) drafts.delete(id)
    if (args.action === 'portraitModels') {
      check(open() && memory.writable(), 'read_only')
      if (pending.has(id)) return { pending: true }
      const draft = drafts.get(id)
      if (draft) return { preview: { image: draft.image, token: draft.token } }
      return { models: await renderer()?.list() ?? [] }
    }
    guard()
    check(!pending.has(id), 'conflict')
    if (args.action === 'discardPortrait') {
      check(typeof args.token === 'string' && drafts.get(id)?.token === args.token, 'conflict')
      drafts.delete(id)
      return {}
    }
    if (args.action === 'designPortrait') {
      check(!drafts.has(id), 'conflict')
      const service = renderer()
      check(service, 'avatar_unavailable')
      check(typeof args.target === 'string' && typeof args.style === 'string' && args.style.length <= 240, 'invalid_input')
      const prompt = [
        'Design your own distinctive avatar as an OpenVulcan assistant. Invent a visual metaphor for your public identity.',
        'One centered, front-facing stylized emblem, square canvas, bold geometric silhouette readable at 32px, safe margins.',
        'Use graphite black, white and vivid Vulcan orange. Add a thin neutral contour around the silhouette for light and dark themes.',
        'Isolate it on transparent alpha where supported. No background tile, frame, checkerboard, text, watermark or mockup.',
        'Public name: ' + name, 'Role: ' + (role || (id === 'cobot' ? 'lead assistant and coordinator' : 'team assistant')),
        args.style.trim() && 'User design preferences: ' + args.style.trim(),
      ].filter(Boolean).join('\n')
      pending.add(id)
      try {
        const image = await service.generate(args.target, prompt, signal, () => {
          guard()
          check(service === renderer(), 'avatar_unavailable')
        }, id === 'cobot' ? 'botMain' : 'botAgent')
        guard()
        const token = randomUUID()
        drafts.set(id, { image, token, revision: String(args.revision), expires: Date.now() + lifetime })
        setTimeout(() => {
          if (drafts.get(id)?.token === token) drafts.delete(id)
        }, lifetime).unref()
        return { token }
      } catch {
        guard()
        throw new Error('avatar_unavailable')
      } finally {
        pending.delete(id)
      }
    }
    check(args.action === 'setPortrait', 'invalid_input')
    return state.write(() => {
      guard()
      const portrait: Portrait = { revision: randomUUID() }
      if (args.token !== undefined) {
        const draft = drafts.get(id)
        check(draft && draft.token === args.token && draft.revision === args.revision, 'conflict')
        portrait.image = draft.image
      } else {
        check(typeof args.preset === 'number' && portraitIds.includes(args.preset), 'invalid_input')
        portrait.preset = args.preset
      }
      state.set(key, portrait)
      drafts.delete(id)
      return { portrait }
    })
  }
}
