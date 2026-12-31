import type { LogFormat } from '../../optimization/format.ts'
import { parentPort, workerData } from 'node:worker_threads'
import { analyzeFile } from '../../optimization/reader.ts'
import { historyWork } from '../../optimization/history-io.ts'
import type { Task } from '../../optimization/service.ts'

const port = parentPort!
async function run({tasks,format}: {tasks:Task[];format:LogFormat}) {
  for (const [i,{key,source}] of tasks.entries()) {
    const outcome = source
      ? await analyzeFile(source,(bytes,logical) => {
          // A whole compressed file may fit in one read while decoding still takes seconds.
          // 压缩输入可能一次读完，解压与分析仍需持续汇报已处理字节。
          port.postMessage({key,index:i+1,bytes,logical})
        },format)
      : {issue:'changed'}
    port.postMessage({key,outcome})
  }
}
if (workerData.history) void historyWork(workerData.history).then(result=>port.postMessage(result))
else void run(workerData)
