import { build } from 'esbuild'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const root = 'packages/openvulcan'
const { name } = JSON.parse(await readFile(root + '/package.json', 'utf8'))
const sdk = new URL(import.meta.resolve('@deepseek-ai/dsh-llm-pi-ai/src/config.ts'))
const license = await readFile(new URL('../LICENSE', sdk), 'utf8')

await build({
  entryPoints: ['index', 'models', 'theme'].map(file => root + '/src/' + file + '.ts'),
  outdir: root + '/lib',
  target: 'node24', bundle: true, platform: 'node', format: 'esm', packages: 'external',
  alias: { '@deepseek-ai/dsh-llm-pi-ai/src/config.ts': fileURLToPath(sdk) },
  banner: { js: '/*! @deepseek-ai/dsh-llm-pi-ai profile compiler\n' + license + '\n*/' },
})

// The Harness page owns React and resolves its own module table.
// React 由 Harness 页面提供，通过宿主模块表加载。
await build({
  entryPoints: [root + '/src/client.tsx'],
  outfile: root + '/lib/client.js',
  target: 'es2022', bundle: true, platform: 'browser', format: 'cjs',
  jsx: 'automatic', external: ['react', 'react/jsx-runtime'], loader: { '.css': 'text', '.svg': 'dataurl', '.png': 'dataurl' },
  banner: { js: 'window.__ModuleLoader__.load({id:' + JSON.stringify(name) +
    ',factory(require){ const module={exports:{}};const exports=module.exports;' },
  footer: { js: 'return module.exports; }});' },
})
