import { Catalog } from '../packages/model-catalog/runtime.ts'
import seed from '../packages/model-catalog/builtin.json' with { type: 'json' }
import { gateways } from '../packages/accounts/services.ts'
import { boundedJSON, object } from '../packages/extensions/http.ts'
import { designAudioModels } from '../packages/media/design-audio.ts'
import { inputEvidence } from '../packages/model-catalog/runtime.ts'
import { verifiedDesignInput } from '../packages/media/design-input.ts'

// Read-only drift check. A provider response cannot sign a catalog or change a DSH profile.
// 只读比对。供应商响应不能直接变更签名清单或用户配置。
const target = process.argv[2]
const catalog = new Catalog('unused', seed.publicKey, seed.index, seed.documents)
const service = gateways(catalog).find(s => s.id === target && (s.owner === 'stepfun' || s.id === 'open-design'))
if (!service) throw new Error('Select open-design, stepfun-cn, stepfun-global, stepfun-plan-cn or stepfun-plan-global.')
const step = service.owner === 'stepfun'
const variable = step ? 'STEP_API_KEY' : 'OPENDESIGN_API_KEY'
const key = process.env[variable]
if (!key) throw new Error('Missing ' + variable)
async function listing(url, field) {
  const response = await fetch(url, {
    headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' },
    signal: AbortSignal.timeout(15000), redirect: 'error', cache: 'no-store',
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error('Model listing failed with HTTP ' + response.status)
  }
  const result = await boundedJSON(response).catch(() => { throw new Error('Invalid model listing.') })
  if (!object(result) || !Array.isArray(result[field]) || !result[field].every(m =>
    object(m) && typeof m.id === 'string' && /^[a-zA-Z0-9._/-]{1,128}$/.test(m.id) && !m.id.includes(key))) {
    throw new Error('Invalid model listing.')
  }
  return result[field]
}
const data = await listing(service.baseURL + '/models', 'data')
const typed = step && data.some(m => typeof m.model_type === 'string' && m.model_type.trim())
const chat = data.filter(m => step ? !typed || ['大语言模型', '路由模型'].includes(m.model_type)
  : m.kind === 'chat' && m.enabled === true)
const doc = catalog.info().providers.find(p => p.id === service.owner)?.installed
const audioCandidates = new Map(designAudioModels(doc).map(m => [m.id, m]))
const inputCoverage = {}
if (!step) {
  for (const input of ['audio', 'file', 'video']) {
    const advertised = chat.filter(m => Array.isArray(m.architecture?.input_modalities) &&
      m.architecture.input_modalities.includes(input)).map(m => m.id)
    const directOptIn = service.models.filter(m => advertised.includes(m.id) && verifiedDesignInput(m, input)).map(m => m.id)
    const external = input === 'audio' ? advertised.filter(id => audioCandidates.has(id)) : input === 'video' ? directOptIn : []
    const disabled = service.models.flatMap(m => {
      const failed = inputEvidence(m, input)?.failed
      return failed ? [{ id: m.id, ...failed, advertised: advertised.includes(m.id) }] : []
    })
    inputCoverage[input] = { advertised, external, directOptIn, disabled,
      unverified: external.filter(id => !directOptIn.includes(id)),
      noAdapter: advertised.filter(id => !directOptIn.includes(id) && !external.includes(id) && !disabled.some(r => r.id === id)) }
  }
}
const live = new Map(chat.map(m => [m.id, m]))
if (step && !live.size) throw new Error('No chat models for this account.')
const signed = new Map(service.models.map(m => [m.id, m]))
const differences = []
for (const [id, m] of live) {
  const local = signed.get(id)
  if (!local) continue
  const inputs = m.architecture?.input_modalities
  const vision = step ? m.enable_vision_input : Array.isArray(inputs) ? inputs.includes('image') : undefined
  const limits = [['context', step ? m.max_input_tokens : m.context_length, local.maxContextWindow],
    ['output', step ? m.max_output_tokens : m.max_completion_tokens, local.maxOutputTokens]]
  for (const [field, upstream, pinned] of limits) {
    if (Number.isSafeInteger(upstream) && upstream > 0 && upstream !== pinned) differences.push({ id, field, upstream, pinned })
  }
  if (typeof vision === 'boolean' && local.input.includes('image') !== vision) differences.push({ id, field: 'image' })
  if (step && Array.isArray(m.reasoning_effort_support_list) &&
    m.reasoning_effort_support_list.some(e => !local.reasoningEfforts.includes(e))) differences.push({ id, field: 'efforts' })
}
const missing = [...live.keys()].filter(id => !signed.has(id))
const media = {}
if (!step) {
  const models = doc.media?.find(entry => entry.providerId === target)?.models ?? []
  for (const kind of ['image', 'video']) {
    const account = new Set(data.filter(m => m.kind === kind && m.enabled === true).map(m => m.id))
    const catalogIds = new Set(models.filter(m => m.action === kind + '_gen').map(m => m.id))
    media[kind] = { account: account.size, signed: catalogIds.size,
      missing: [...account].filter(id => !catalogIds.has(id)),
      notOfferedByAccount: [...catalogIds].filter(id => !account.has(id)) }
    if (media[kind].missing.length) process.exitCode = 1
  }
  if (!live.size && !media.image.account && !media.video.account) throw new Error('No enabled models for this account.')
  // Discovery only. Media directory entries are not grants for inference.
  // 独立媒体目录只做差异检查，不据此授权推理。
  const discovery = await listing(new URL('/api/v1/media/models?include_audio=true', service.baseURL), 'models')
  media.additional = discovery.filter(m => m.enabled === true && !models.some(local => local.id === m.id))
    .map(m => ({ id: m.id, kind: typeof m.kind === 'string' && /^[a-z0-9_]{1,48}$/.test(m.kind) &&
      !m.kind.includes(key) ? m.kind : 'unknown' }))
}
const routes = Object.groupBy([...live.keys()].filter(id => signed.has(id)), id => signed.get(id).api)
console.log(JSON.stringify({ target, version: seed.index.version, accountChatModels: live.size, signed: signed.size,
  missing, notOfferedByAccount: [...signed.keys()].filter(id => !live.has(id)), differences, ...(!step && { routes, inputCoverage, media }) }, null, 2))
if (missing.length) process.exitCode = 1
