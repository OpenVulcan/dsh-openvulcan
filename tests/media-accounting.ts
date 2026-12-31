import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import { UsageLedger } from '../packages/usage/ledger.ts'
import { mediaRecorder } from '../packages/usage/media.ts'
import { packPage, receivePages } from '../packages/usage/wire.ts'
import { createRater } from '../packages/usage/report.ts'
import { PriceStore } from '../packages/usage/store.ts'

export function collectMedia(t:TestContext, ctx:Context, snapshot = new PriceStore('.').snapshot) {
  const ledger = new UsageLedger()
  t.after(()=>ledger.close())
  const record = mediaRecorder(ledger,()=>assert.fail())
  const get = ctx.get?.bind(ctx)
  Object.assign(ctx,{ get:(key:string)=>key==='openvulcanMediaUsage' ? record :
    key==='openvulcanMediaPrices' ? ()=>snapshot : get?.(key) })
  return async () => {
    const page = packPage({cursor:'fixture',blocks:[...ledger.snapshot(new Map()).blocks.values()],failed:0})
    const data = (await receivePages(JSON.parse(JSON.stringify(page)),async()=>assert.fail()))()
    return createRater({...snapshot,choices:{},stale:false,revision:''},undefined,7)(data.values()).rows
  }
}
