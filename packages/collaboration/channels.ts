import type { Context } from '@deepseek-ai/cordis'
import { check, field, object, type Input } from './board.ts'
import { cliHelp, cliRead, cliStatus } from './cobot/cobot-cli.ts'
import { crewWebTools } from './cobot/cobot-crew-web.ts'
import { searchQueryLimit } from './web-search.ts'
import { documentNode } from './cobot/cobot-feishu.ts'
import { redactJson, bounded } from './cobot/redact.ts'
import type { ImageBlock } from '@deepseek-ai/dsh-llm'
import { caps } from './team-types.ts'
import type { Route } from './contracts.ts'
import type { Channel } from './team-types.ts'

export interface Channels {
  images?(uploads: unknown, routes: Route[], signal: AbortSignal): Promise<ImageBlock[]>
  identify(id: Channel, signal: AbortSignal): Promise<string | undefined>
  read(
    id: Channel,
    identity: string,
    provider: string,
    query: Input,
    signal: AbortSignal,
    verify: () => void
  ): Promise<unknown>
  skills?(names: string[], signal: AbortSignal): Promise<{ name: string; body: string }[]>
}
export const instructions =
  'read_source(channel,operation,params) reads authorized sources only. Cite sources. Never expose private data to another service. web: web_search {query} or, if supported, {type:"image",query?,imageUrl?} with text or a public image URL. web_fetch {url,offset?}. ' +
  cliHelp
export function channels(ctx: Context): Channels {
  const webRequests = new WeakMap<AbortSignal, ReturnType<typeof crewWebTools>>()
  const identify = async (id: Channel, signal: AbortSignal) =>
    id === 'web' ? 'web' : (await cliStatus(ctx, id, signal)).identity
  return {
    identify,
    async images(uploads, routes, signal) {
      const service = ctx.get('attachments')
      check(service && Array.isArray(uploads) && uploads.length <= caps.images, 'unsupported')
      let bytes = 0
      const parts = uploads.map((url) => {
        check(typeof url === 'string')
        const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([\w+/]+=*)$/.exec(url)
        check(match)
        bytes += Buffer.byteLength(match[2]!, 'base64')
        check(bytes <= caps.bytes, 'large')
        return {
          type: 'image' as const,
          mediaType: match[1] as 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif',
          data: match[2]!,
        }
      })
      for (const route of routes) {
        const info = await ctx.llm.resolveModelInfo(route.provider, route.model, signal)
        check(!info.inputModalities || info.inputModalities.includes('image'), 'image')
      }
      signal.throwIfAborted()
      const admitted = await service.admitPromptContent(parts)
      check(admitted.every((v) => v.type === 'image'))
      return admitted
    },
    async skills(names, signal) {
      const out = []
      for (const name of names) {
        signal.throwIfAborted()
        const def = await ctx.get('skills')?.get(name, { signal })
        if (def?.invocation.modelInvocable) out.push({ name, body: bounded(def.content, 1200) })
      }
      return out
    },
    async read(id, identity, provider, query, signal, verify) {
      const operation = field(query.operation)
      const params = object(query.params ?? {})
      const validate = async () => {
        signal.throwIfAborted()
        verify()
        check(identity && (await identify(id, signal)) === identity, 'revoked')
        verify()
      }
      await validate()
      let data: unknown
      if (id === 'web') {
        check(operation === 'web_search' || operation === 'web_fetch')
        let pending = webRequests.get(signal)
        if (!pending) {
          pending = crewWebTools(ctx, provider, signal, verify)
          webRequests.set(signal, pending)
        }
        const tool = (await pending)[operation]
        check(tool, 'unsupported')
        data = await tool.run({
          url: field(params.url, 2048, operation !== 'web_fetch'),
          query: field(params.query, searchQueryLimit, operation !== 'web_search' || params.type === 'image'),
          ...params.type !== undefined && {type:field(params.type, 16)},
          ...params.imageUrl !== undefined && {imageUrl:field(params.imageUrl, 2048)},
          offset: params.offset as number | undefined,
        })
      } else {
        data = await cliRead(ctx, id, operation, params, signal)
      }
      await validate()
      const json = redactJson(data, id === 'feishu' && operation === 'wiki' && data ? documentNode(data) : undefined)
      return {
        source: id,
        operation,
        evidence: bounded(json, 4800),
        truncated: bounded(json, 4800).length < json.length,
      }
    },
  }
}
