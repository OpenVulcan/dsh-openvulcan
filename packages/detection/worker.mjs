import { parentPort, workerData } from 'node:worker_threads'
import { channel } from 'node:diagnostics_channel'
import { readFile, stat } from 'node:fs/promises'
import { DEFAULT_DATA_URLS, generateChallenges, loadDetector } from './dubias.mjs'

const { cache } = workerData
const ttlSeconds = 24 * 60 * 60
const requests = channel('undici:request:create')
let loaded
async function stamp() {
  const info = await stat(cache).catch(() => null)
  if (info?.isFile() && Date.now() - info.mtimeMs < ttlSeconds * 1000) {
    return [info.ino, info.size, info.mtimeMs].join('/')
  }
}

async function reference(id, source) {
  // Reuse decoded data only while the same fresh file exists. The SDK owns version checks and atomic replacement.
  // 缓存文件未变且在有效期内时复用解析结果。版本比对和原子更新由 SDK 负责。
  const before = await stamp()
  if (before && before === loaded && detector) return detector
  const observe = ({ request }) => {
    if (request.path.endsWith('/bundle.json')) parentPort.postMessage({ id, stage: 'bankManifest' })
    else if (request.path.includes('/chunks/')) parentPort.postMessage({ id, stage: 'bankDownload' })
  }
  requests.subscribe(observe)
  try {
    const next = await loadDetector({ source, cache, ttl: ttlSeconds })
    const after = await stamp()
    loaded = before === after ? after : undefined
    return next
  } finally {
    requests.unsubscribe(observe)
  }
}

// One bank per round. Never pass account credentials or host messages to the SDK.
// 同一轮使用同一份参考库，SDK 不接触账号凭据和会话历史。
let detector
let render
parentPort.on('message', async ({ id, request }) => {
  try {
    if (request.answers) {
      const a = detector.analyze(request.answers)
      const replay = !!(a.replay?.pairs.length || a.replay?.references.length)
      const confidence = !replay && a.used_outputs === 3 && a.decision === 'scored' ? a.probability : null
      const candidates = a.results.slice(0, 3).map(row => ({
        id: row.model, name: row.display_name, score: row.score, probability: confidence === null ? null : row.probability,
      }))
      parentPort.postMessage({ id, value: { decision: a.decision, used: a.used_outputs, replay, confidence, candidates } })
    } else {
      const source = request.source === 'auto' ? DEFAULT_DATA_URLS : DEFAULT_DATA_URLS[request.source === 'official' ? 0 : 1]
      detector = await reference(id, source)
      const questions = generateChallenges(request.count)
      if (request.images) {
        parentPort.postMessage({ id, stage: 'rendering' })
        if (!render) {
          const { promptRenderer, PROMPT_FONT_URL } = await import('./dubias-image.mjs')
          render = promptRenderer(new Uint8Array(await readFile(PROMPT_FONT_URL)).buffer)
        }
        // Finish every image before any paid request, including the text half of a comparison.
        // 对照组共用同一批题，所有图片就绪后才允许发出第一条付费请求。
        for (const q of questions) q.image = await render(q.prompt)
      }
      parentPort.postMessage({ id, value: { builtAt: detector.builtAt, questions } })
    }
  } catch {
    parentPort.postMessage({ id, failed: true })
  }
})
