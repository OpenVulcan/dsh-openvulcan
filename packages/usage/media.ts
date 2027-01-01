import { botReference } from './bot-reference.ts'
import type { MediaEvent } from '../media/meter.ts'
import { digest, type UsageLedger } from './ledger.ts'
import type { Sample } from './prices.ts'

export function mediaRecorder(ledger: UsageLedger, onFailure: () => void) {
  return ({ provider, model, time, id, detail, resume, botKind }: MediaEvent) => {
    try {
      // Polling, downloading and resuming share the submission. A cleared row stays cleared.
      // 提交、轮询、恢复和下载只计一笔，清除过的记录不因再次轮询恢复。
      const key = 'media:' + digest(JSON.stringify([detail.service,provider,model,detail.action,id]))
      const previous = ledger.currentSample(key)
      const old = previous?.sample
      if (previous && !old || resume && !old || old?.media?.status === 'failed') return
      if (old?.media?.status === 'completed') {
        // A successful retry of just the download may fill in previously unknown image dimensions.
        // 云端成功后下载曾中断，只允许补齐第一次成功下载时测得的像素。
        if (!resume || detail.status !== 'completed' || detail.action !== 'image_gen' ||
          old.media.pixels !== undefined || detail.pixels === undefined) return
        detail = { ...old.media, pixels:detail.pixels }
      }
      const amounts = { ...old?.media?.amounts, ...detail.amounts }
      // Credentials may change before a resume. Keep submission terms, only enrich measured quantities.
      // 恢复前可能切换了凭据，按提交时的条件结算，仅补充实测用量。
      const media = { ...detail, ...old?.media, status:detail.status, amounts,
        pixels:detail.pixels ?? old?.media?.pixels, totalTokens:detail.totalTokens ?? old?.media?.totalTokens }
      const { input=0, output=0, read=0 } = amounts
      const owner = old ? old.botKind : botKind
      const sample: Sample = { source:owner ? 'collaboration' : 'media',
        ...(owner && { botKind:owner, botRef:old?.botRef ?? botReference(key) }), provider, model, media, time:old?.time ?? time,
        input, output, read, write:0, total:media.totalTokens ?? input+output+read, attempt:media.status !== 'completed' }
      ledger.replace([{ key, previous:previous?.token, revision:digest(JSON.stringify(sample)), records:[sample] }])
    } catch { onFailure() }
  }
}
