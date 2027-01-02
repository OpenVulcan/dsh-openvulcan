import { gitHost } from './git-build.mjs'
import { runtimeName as name } from './package-names.mjs'
import { resources, vendor, verifyDubias } from './sync-dubias.mjs'
import { build } from 'esbuild'
import { copyFile, readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { verifyPrices, verifyMedia } from '../packages/model-catalog/pricing.ts'
const pricingKey = await readFile('packages/model-catalog/release.pub', 'utf8')
const textPricing = verifyPrices(JSON.parse(await readFile('packages/usage/prices.json', 'utf8')), pricingKey)
const mediaPricing = verifyMedia(JSON.parse(await readFile('packages/usage/media-prices.json', 'utf8')), pricingKey)
if (textPricing.version !== mediaPricing.version || textPricing.updated !== mediaPricing.updated) throw new Error('Mismatched price catalogs.')
const root = 'packages/openvulcan'
const { dependencies } = JSON.parse(await readFile(root + '/package.json', 'utf8'))
const core = JSON.parse(await readFile(new URL(import.meta.resolve('vulcanskills/package.json')), 'utf8'))
// Runtime modules are bundled, but Node resolves their external dependencies from the DSH package.
// 运行时随主包编译，外部依赖由 DSH 主包解析。
for (const [dependency, range] of Object.entries(core.dependencies)) {
  if (dependencies[dependency] !== range) throw new Error('Align the VulcanSkills dependency: ' + dependency + '@' + range)
}
const sdk = new URL(import.meta.resolve('@deepseek-ai/dsh-llm-pi-ai/src/config.ts'))
const license = await readFile(new URL('../LICENSE', sdk), 'utf8')

await build({
  entryPoints: ['index', 'models', 'detection', 'theme', 'environment', 'project-groups', 'usage', 'optimization', 'optimization-worker', 'git', 'archive', 'memory', 'collaboration', 'notifications'].map(file => root + '/src/' + file + '.ts').concat(root + '/src/skills.js'),
  plugins: [await gitHost()],
  outdir: root + '/lib',
  define: { __OPENVULCAN_PRICING_KEY__: JSON.stringify(pricingKey) },
  target: 'node24', bundle: true, platform: 'node', format: 'esm', packages: 'external',
  alias: {
    '@deepseek-ai/dsh-llm-pi-ai/src/config.ts': fileURLToPath(sdk),
    'vulcanskills/core': fileURLToPath(import.meta.resolve('vulcanskills/core')),
  },
  banner: { js: '/*! @deepseek-ai/dsh-llm-pi-ai profile compiler\n' + license + '\n*/' },
})

await verifyDubias()
for (const file of resources) await copyFile(vendor + '/' + file, root + '/lib/' + file)
await copyFile('packages/detection/worker.mjs', root + '/lib/detection-worker.mjs')

// These are launched as child processes relative to the bundled skill runtime.
// 两个子进程入口与打包后的运行时保持同目录。
for (const file of ['node-worker.mjs', 'python-worker.py']) {
  await copyFile(new URL(import.meta.resolve('vulcanskills/workers/' + file)), root + '/lib/' + file)
}

// DialogPill is private to StatsPills. Export it only from the in-memory build,
// keeping the exact dock template, useStatDialog and both CSS modules together.
// 只在构建内存中导出 DSH 的私有组件，原样复用底栏模板、交互和样式。
const stats = new URL(import.meta.resolve('@deepseek-ai/dsh-client-ui-chat/src/client/chat/StatsPills.tsx'))
const chatLicense = await readFile(new URL('../../../LICENSE', stats), 'utf8')
const hostModules = ['react', 'react/jsx-runtime', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives/client']
// Reuse the host rendering without subscribing to the foreground DSH session.
const meterFile = new URL(import.meta.resolve('@deepseek-ai/dsh-client-ui-conversation/src/client/skeleton/ContextMeter.tsx'))
async function contextDetails() {
  const source = (await readFile(meterFile, 'utf8')).replaceAll('\r\n', '\n')
  const cut = (a, b) => {
    const start = source.indexOf(a), end = source.indexOf(b, start)
    if (start < 0 || end < start) throw Error('Review DSH ContextMeter template before upgrading')
    return source.slice(start, end)
  }
  return "import css from './ContextMeter.module.css'\n" +
    cut('const READING_SLOT', 'export interface ContextMeterProps') +
    'export function ContextDetails({context, reading, percent, breakdown, t, marker}) {\n' +
    cut('  const [headBefore', '  return (\n    <span ref={rootRef}') +
    'return <>' + cut('<div className={css.header}>', '\n        </div>\n      </Portal>')
      .replace('<div className={css.bar}>', '<div className={css.bar + " ov-bot-window-track"}>{marker}') + '</>}'
}
const statPill = {
  name: 'dsh-stat-pill',
  setup(builder) {
    builder.onResolve({ filter: /^openvulcan:(stat-pill|context-meter)$/ }, ({ path }) => ({ path, namespace: 'dsh' }))
    builder.onLoad({ filter: /.*/, namespace: 'dsh' }, async ({ path }) => {
      const meter = path === 'openvulcan:context-meter'
      const { outputFiles } = await build({
        stdin: {
          contents: meter ? await contextDetails() : await readFile(stats, 'utf8') + '\nexport { DialogPill, dialogCss }',
          sourcefile: 'StatsPills.tsx', resolveDir: dirname(fileURLToPath(meter ? meterFile : stats)), loader: 'tsx',
        },
        bundle: true, write: false, outdir: 'out', format: 'esm', target: 'es2022',
        jsx: 'automatic', external: hostModules, minifyWhitespace: true, loader: { '.module.css': 'local-css' },
      })
      const js = outputFiles.find(file => file.path.endsWith('.js')).text
      const css = outputFiles.find(file => file.path.endsWith('.css')).text
      return { contents: js + '\nexport const statStyles = ' + JSON.stringify(css) }
    })
  },
}

// The Harness page owns React and resolves its own module table.
// React 由 Harness 页面提供，通过宿主模块表加载。
await build({
  entryPoints: [root + '/src/client.tsx'],
  outfile: root + '/lib/client.js',
  target: 'es2022', bundle: true, platform: 'browser', format: 'cjs',
  jsx: 'automatic', external: hostModules, plugins: [statPill], loader: { '.css': 'text', '.svg': 'dataurl', '.png': 'dataurl', '.webp': 'dataurl' },
  banner: { js: '/*! @deepseek-ai/dsh-client-ui-chat stat pills\n' + chatLicense + '\n*/\nwindow.__ModuleLoader__.load({id:' + JSON.stringify(name) +
    ',factory(require){ const module={exports:{}};const exports=module.exports;' },
  footer: { js: 'return module.exports; }});' },
})
