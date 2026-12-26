import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = file => JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'))
const { devDependencies } = read('../package.json')
const { engines } = read('../packages/openvulcan/package.json')
const baseline = devDependencies['@deepseek-ai/dsh-llm']
assert.equal(engines.dsh, '>=' + baseline, 'The plugin minimum must match the DSH development baseline')
for (const [name, version] of Object.entries(devDependencies)) {
  if (name.startsWith('@deepseek-ai/dsh-')) assert.equal(version, baseline, 'Mismatched DSH package: ' + name)
}

export const versions = [baseline]
