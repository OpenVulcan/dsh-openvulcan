import { randomUUID, randomBytes, createHash, timingSafeEqual } from 'node:crypto'
import { createServer, type ServerResponse } from 'node:http'
import { check, field } from './cobot-ledger.ts'
import { relayMessage, relayQuestion } from './bot-relay.ts'

type Ask = (question: string, signal: AbortSignal, run: string) => Promise<string>
type Entry = { acceptText: boolean; url: string; expires: number; channel: string; close(): void }
const hash = (value: string) => createHash('sha256').update(value).digest()
const lifetime = 3600_000
const protocol = '2025-06-18'
const description = { name: 'ask_bot', description: 'Ask one standalone question. No conversation history, files or tools.',
  inputSchema: { type: 'object', properties: { text: { type: 'string', maxLength: 8000 } }, required: ['text'], additionalProperties: false } }

const runKey = { type:'string', maxLength:128, pattern:'^[a-zA-Z0-9._:-]+$' }
const startTool = { name:'start_run', description:'Start one standalone question. Reuse key on retries within this grant.',
  inputSchema:{ ...description.inputSchema, properties:{ ...description.inputSchema.properties, key:runKey }, required:['key','text'] } }
const statusTool = { name:'get_run', description:'Read the state or answer of a run started with this grant.',
  inputSchema:{ type:'object', properties:{ id:{ type:'string' } }, required:['id'], additionalProperties:false } }
const tools = [description, startTool, statusTool]
type Run = { id:string; state:'running'|'completed'|'failed'; text?:string }

function send(res: ServerResponse, status: number, body?: unknown) {
  if (res.destroyed || res.writableEnded) return
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  res.end(body === undefined ? undefined : JSON.stringify(body))
}

// One short-lived token binds one loopback port, protocol family, room and model.
// 每次授权仅绑定一个回环端口、协议类型、房间和模型，重启不恢复监听。
export function gateways() {
  const routes = new Map<string, Entry>()
  const status = (room: string) => {
    const row = routes.get(room)
    if (row?.url) return { url: row.url, expires: row.expires, channel: row.channel, acceptText: row.acceptText }
  }
  const stop = (room?: string) => {
    if (room) routes.get(room)?.close()
    else for (const slot of routes.values()) slot.close()
  }
  async function start(room: string, channel: string, sender: string, ask: Ask, valid: () => boolean, acceptText = false) {
    const relay = channel !== 'api'
    check(!acceptText || relay, 'invalid_input')
    check(!relay || (['feishu','wechat','qq'].includes(channel) && /^[\w.@-]{1,128}$/.test(sender)), 'invalid_input')
    check(valid() && !routes.has(room), 'conflict')
    const token = randomBytes(32).toString('base64url')
    const secret = hash('Bearer ' + token)
    const scope = new AbortController()
    // Run identities and replies cannot be queried by a replacement grant.
    // 不同授权不共享幂等键和结果，旧授权失效后不再提供查询。
    const runs = new Map<string, Run>()
    const keys = new Map<string, { fingerprint: string; run: Run }>()
    let calls = 0, active = false, host = ''
    const allowed = () => !scope.signal.aborted && Date.now() < slot.expires && valid()
    const server = createServer({ requestTimeout: 10_000, headersTimeout: 5000, maxHeaderSize: 4096 }, async (req, res) => {
      const client = new AbortController()
      res.on('close', () => client.abort())
      try {
        if (!host || req.headers.host !== host || req.headers.origin !== undefined ||
            !timingSafeEqual(hash(req.headers.authorization ?? ''), secret) || !allowed()) return send(res, 403)
        const rpc = req.url === '/mcp'
        const startRun = req.url === '/v1/runs'
        const statusRun = req.url === (relay ? '/relay/status' : '/v1/status')
        if (!statusRun && (relay ? req.url !== '/relay' : !rpc && !startRun && req.url !== '/v1/ask')) return send(res, 404)
        if (req.method !== 'POST') return send(res, 405)
        if (req.headers['content-type']?.split(';')[0] !== 'application/json') return send(res, 415)
        const chunks: Buffer[] = []
        let size = 0
        for await (const chunk of req) {
          size += chunk.length
          if (size > 32768) return send(res, 413)
          chunks.push(chunk)
        }
        const body = JSON.parse(Buffer.concat(chunks).toString())
        check(body && typeof body === 'object' && !Array.isArray(body))
        if (!allowed()) return send(res, 403)
        const answer = (result: unknown) => send(res, 200, rpc ? { jsonrpc:'2.0', id:body.id, result } : result)
        if (rpc) {
          check(body.jsonrpc === '2.0' && typeof body.method === 'string')
          if (body.id === undefined && body.method.startsWith('notifications/')) return send(res, 202)
          check(typeof body.id === 'string' || Number.isSafeInteger(body.id))
          if (body.method === 'initialize') return answer({ protocolVersion: protocol, capabilities:{ tools:{} },
            serverInfo:{ name:'openvulcan-bots', version:'1.0' } })
          if (body.method === 'ping') return answer({})
          if (body.method === 'tools/list') return answer({ tools })
          if (body.method !== 'tools/call' || !tools.some(t => t.name === body.params?.name)) return send(res, 200,
            { jsonrpc:'2.0', id:body.id, error:{ code:-32601, message:'Method or tool not found' } })
        }
        const params = rpc ? body.params.arguments : body
        check(params && typeof params === 'object' && !Array.isArray(params))
        const show = (run: Run) => answer(rpc ? { content:[{ type:'text', text:JSON.stringify(run) }] } : run)
        if (statusRun || (rpc && body.params.name === statusTool.name)) {
          check(Object.keys(params).length === 1)
          const run = runs.get(field(params.id, 128))
          return run ? show(run) : send(res, 404)
        }
        const background = startRun || (rpc && body.params.name === startTool.name)
        const event = relay ? relayMessage(channel, sender, body) : undefined
        if (!relay) check(Object.keys(params).length === (background ? 2 : 1))
        const text = event ? relayQuestion(event.text, body.attachment, acceptText) : field(params.text, 8000)
        const raw = background ? params.key : req.headers['idempotency-key']
        if (background || raw !== undefined) check(typeof raw === 'string' && /^[a-zA-Z0-9._:-]{1,128}$/.test(raw))
        const key = event?.id ?? raw
        const existing = key && keys.get(key)
        const fingerprint = hash(text).toString('hex')
        const reply = (run: Run) => {
          res.setHeader('X-Run-Id', run.id)
          if (background) return show(run)
          if (run.state === 'running') return send(res, 202, run)
          if (run.state === 'failed') return send(res, 502)
          answer(rpc ? { content:[{ type:'text', text:run.text }] } :
            event ? { channel, to:sender, id:event.id, text:run.text } : { text:run.text })
        }
        if (existing) {
          if (existing.fingerprint !== fingerprint || event) return send(res, 409, { id:existing.run.id })
          return reply(existing.run)
        }
        if (active || calls >= 30) return send(res, 429)
        const run: Run = { id:randomUUID(), state:'running' }
        runs.set(run.id, run)
        if (key) keys.set(key, { run, fingerprint })
        active = true
        calls++
        const signals = [scope.signal, AbortSignal.timeout(90_000)]
        if (!background && !key) signals.push(client.signal)
        const signal = AbortSignal.any(signals)
        const execute = async () => {
          try {
            const result = await ask(text, signal, run.id)
            check(!signal.aborted && allowed())
            run.text = result
            run.state = 'completed'
          } catch { run.state = 'failed' } finally { active = false }
        }
        if (background) {
          reply(run)
          void execute()
          return
        }
        await execute()
        if (!allowed()) return send(res, 403)
        if (!res.destroyed && !res.writableEnded) reply(run)
      } catch { send(res, 400) }
    })
    server.maxConnections = 6
    server.setTimeout(95_000)
    const timer = setTimeout(() => slot.close(), lifetime)
    timer.unref()
    const slot: Entry = { acceptText, channel, expires: Date.now() + lifetime, url:'', close() {
      if (scope.signal.aborted) return
      scope.abort()
      clearTimeout(timer)
      routes.delete(room)
      server.close()
      server.closeAllConnections()
    } }
    routes.set(room, slot)
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        scope.signal.addEventListener('abort', () => reject(Error('revoked')), { once:true })
        server.listen({ host:'127.0.0.1', port:0, signal:scope.signal }, resolve)
      })
      const address = server.address()
      check(address && typeof address === 'object' && allowed())
      host = '127.0.0.1:' + address.port
      slot.url = 'http://' + host
      server.unref()
      return { ...status(room), token }
    } catch { slot.close(); throw Error('unavailable') }
  }
  return { start, status, stop }
}
