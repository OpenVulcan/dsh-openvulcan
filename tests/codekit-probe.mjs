import { ManagedSkills, legacyGuideName } from '@openvulcan/vulcan-skills/core'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { versions } from '../scripts/versions.mjs'
import { setTimeout as delay } from 'node:timers/promises'

export const name = 'codekit-test'
const kitOnly = process.env.OV_CODEKIT_PROBE_ONLY === '1'
export const inject = ['tools', 'agents', 'agentPresets', 'profileContext', 'skills', 'vulcanSkillsStartup', 'workingDirectory']

// Run the installed host's catalog and slash-command hooks without invoking a model.
// 运行对应宿主的目录和斜杠命令钩子，无须调用模型。
async function preStep(ctx, agent, signal) {
  const url = new URL('../.matrix/' + versions[0] + '/node_modules/@deepseek-ai/dsh-tool-skill/lib/index.js', import.meta.url)
  const { apply } = await import(url.href)
  const hooks = []
  apply({
    get: key => ctx.get(key), workingDirectory: ctx.workingDirectory, skills: ctx.skills, tools: { register() {} },
    on(event, fn) { assert.equal(event, 'agent/pre-step'); hooks.push(fn) },
  })
  return async (text, visible = []) => {
    const messages = [{ id: randomUUID(), source: { kind: 'user' }, content: [{ type: 'text', text }] }]
    const end = async () => ({ kind: 'continue', messages: [...messages, ...visible] })
    const result = await hooks.reduceRight((next, hook) => () => hook({ agent, signal, messages }, next), end)()
    const catalog = result.messages.find(m => m.source.kind === 'skill-catalog')
    const slash = result.messages.find(m => m.source.kind === 'skill-invocation')
    return { catalog, slash, entry: catalog?.source.entries.find(e => e.name === 'codekit') }
  }
}

export function apply(ctx) {
  let deny = false
  let denyWrite = false
  ctx.on('tools/pre-execute', (exec, next) => {
    if (denyWrite && exec.name === 'apply_patch') return { kind: 'deny', reason: 'probe-write-denied' }
    if (deny && /^(?:vs_|vulcan_codekit_)/.test(exec.name)) return { kind: 'deny', reason: 'probe-denial' }
    return next()
  })
  const cwd = ctx.profileContext.cwd
  async function verify(preset) {
    const signal = AbortSignal.timeout(220_000)
    const { agent, dispose } = await ctx.agents.create({
      sessionId: randomUUID(), meta: { cwd, agentPreset: preset },
      setup: async inner => { await ctx.agentPresets.mount(inner, preset) },
    })
    const ptc = preset === 'ptc'
    const call = async (name, args, scope = agent) => {
      const request = ptc ? { description: 'Exercise local tools', code: 'inspect(await tools.' + name + '(' + JSON.stringify(args) + '))' } : args
      const { results } = await ctx.tools.execute({ agent: scope, signal, calls: [
        { type: 'tool-call', id: randomUUID(), name: ptc ? 'run_code' : name, arguments: JSON.stringify(request) },
      ] })
      const result = results[0].result
      if (result.isError) throw new Error(result.error.message)
      return ptc ? JSON.parse(result.value.logs.join('')) : result.value
    }
    try {
      const store = new ManagedSkills([], process.env.VULCANSKILLS_HOME)
      const waitFor = async check => {
        const until = Date.now() + 5000
        do {
          if (await check()) return
          await delay(80)
        } while (Date.now() < until)
        assert.fail('Timed out waiting for the DSH skill registration change.')
      }
      const instructions = async () => (await ctx.skills.list({ scope: agent, cwd, signal })).find(s =>
        s.provider === 'vulcan-skills' && s.name === 'codekit')
      await waitFor(instructions)
      const guideName = (await instructions()).name
      const getGuide = () => ctx.skills.get(guideName, { scope: agent, cwd, signal })
      assert.deepEqual((await instructions()).invocation, { userInvocable: true, modelInvocable: false })
      assert((await getGuide()).content.includes('vulcan_codekit_repo_map'))
      const names = ctx.tools.getAll(agent).map(t => t.name)
      const native = ['repo_map', 'ast_tree', 'ast_detail', 'node_source', 'rg', 'markdown_menu', 'patch']
      const others = kitOnly ? [] : ['vulcan_tools_call', 'vulcan_skills_call']
      for (const tool of [...others, ...native.map(id => 'vulcan_codekit_' + id)]) {
        assert.equal(names.includes(tool), !ptc, 'Unexpected visibility: ' + tool)
      }
      const sample = { path: 'sample.ts' }
      const file = path.join(cwd, sample.path)
      const code = 'export function greet() { return "你好" }'
      writeFileSync(file, code)
      deny = true
      await assert.rejects(call('vulcan_codekit_repo_map', {}), /probe-denial/)
      deny = false
      if (!kitOnly) {
        const end = Date.now() + 10_000
        let guide
        do {
          guide = (await ctx.skills.list({ scope: agent, cwd, signal })).find(s => s.provider === 'vulcan-skills' && s.name === 'vs-openvulcan-echo')
          if (!guide) await delay(80)
        } while (!guide && Date.now() < end)
        assert(guide, 'VulcanSkills did not expose its guide.')
        const instruction = await ctx.skills.get(guide.name, { scope: agent, cwd, signal })
        assert(instruction?.invocation.modelInvocable && instruction.invocation.userInvocable)
        assert(instruction.content.includes(readFileSync(guide.path, 'utf8').trim()))
        assert(instruction.content.includes('vulcan_skills_call') && instruction.content.includes('python_echo'))
        const text = 'probe'
        const request = { skill: guide.name, action: 'python_echo', arguments: { text } }
        const discovery = await call('vulcan_skills_call', { operation: 'list' })
        assert.deepEqual(discovery.skills.map(s => [s.skill, s.actions]), [[guide.name, ['python_echo']]])
        const spec = await call('vulcan_skills_call', { operation: 'describe', skill: guide.name, action: 'python_echo' })
        assert.equal(spec.parameters.properties.text.type, 'string')
        deny = true
        await assert.rejects(call('vulcan_skills_call', request), /probe-denial/)
        deny = false
        if (!ptc) {
          const direct = ctx.tools.getAll(agent).find(t => t.name.startsWith('vs_openvulcan_echo_node_echo_'))
          assert(direct)
          assert.deepEqual(await call(direct.name, { text }), { text, runtime: 'node' })
          const long = '📚中文a'.repeat(5100)
          const result = await call(direct.name, { text: long })
          assert(result.truncated && result.bytes > Buffer.byteLength(long))
          let offset = 0, recovered = ''
          do {
            const page = await call(result.readTool, { resultId: result.resultId, offset })
            recovered += page.text
            offset = page.nextOffset
          } while (offset !== null)
          assert.deepEqual(JSON.parse(recovered), { text: long, runtime: 'node' })
          assert.equal(readFileSync(result.locator, 'utf8'), recovered)
        }
        assert.deepEqual(await call('vulcan_skills_call', request), { text, runtime: 'python' })
        const large = await call('vulcan_skills_call', { ...request, arguments: { text: 'b'.repeat(65000) } })
        assert.equal(large.truncated, true)
        assert.equal(JSON.parse(readFileSync(large.locator, 'utf8')).text.length, 65000)
        if (!ptc) {
          // Observe the real DSH registry, including catalog updates outside the UI.
          // 检查 DSH 实际注册项及管理页以外的目录变更。
          const explicit = () => ctx.tools.getAll(agent).find(t => t.name.startsWith('vs_openvulcan_echo_node_echo_'))
          const guideNow = () => ctx.skills.get(guide.name, { scope: agent, cwd, signal })
          await store.setMode('openvulcan.echo', 'node_echo', 'implicit')
          await waitFor(async () => !explicit() && (await guideNow())?.content.includes('`node_echo`'))
          assert.deepEqual(await call('vulcan_skills_call', { ...request, action: 'node_echo' }), { text, runtime: 'node' })
          await store.setEnabled('openvulcan.echo', false)
          await waitFor(async () => !ctx.tools.getRegistration('vulcan_skills_call', agent) && !await guideNow())
          await store.setMode('openvulcan.echo', 'node_echo', 'default')
          await store.setEnabled('openvulcan.echo', true)
          await waitFor(async () => explicit() && await guideNow())
        }
      }
      const map = await call('vulcan_codekit_repo_map', {})
      assert(map.languages.some(l => l.name === 'TypeScript' && l.code > 0))
      const { nodes } = await call('vulcan_codekit_ast_detail', sample)
      const match = nodes.find(m => m.kind === 'typescript-function')
      assert(match)
      const read = () => call('vulcan_codekit_node_source', { ...sample, node: match.node })
      assert.equal((await read()).source, code.slice('export '.length))
      const kit = (id, args) => call('vulcan_codekit_' + id, args)
      const dir = path.join(cwd, 'src')
      mkdirSync(dir, { recursive: true })
      writeFileSync(path.join(cwd, '.gitignore'), 'ignored.ts\n')
      writeFileSync(path.join(dir, 'ignored.ts'), code)
      const other = path.join(dir, 'other.ts')
      const original = 'class C {\r\n  greet() { return "你好" }\r\n}\r\n'
      writeFileSync(other, original)
      const tree = await kit('ast_tree', { extensions: 'typescript' })
      const files = tree.directories.flatMap(group => group.files)
      assert.equal(files.length, 2)
      assert(files.some(item => item.path === 'src/other.ts' && item.total >= 2))
      const found = await kit('rg', { rg_pattern: '(?<=return )"你好"', regex_engine: 'pcre2', dir: 'src' })
      assert.equal(found.items.length, 1)
      const method = found.items[0].owner
      assert.equal(method.kind, 'typescript-method')
      assert.equal((await kit('rg', { rg_pattern: '你好', noignore: true })).items.length, 3)
      await assert.rejects(kit('rg', { rg_pattern: '(' }), /ripgrep failed/)
      writeFileSync(path.join(cwd, 'readme.md'), '# Title\n~~~ts\n# fake\n~~~\n## Part ##\n#### nope')
      writeFileSync(path.join(dir, 'notes.md'), '### 子目录\n')
      assert.equal((await kit('markdown_menu', {})).items.length, 2)
      const menu = await kit('markdown_menu', { path: '.\nreadme.md', recursive: true })
      assert.deepEqual(menu.items.map(row => row.level), [1, 2, 3])
      writeFileSync(path.join(cwd, 'readme.md'), '# Heading\n'.repeat(82))
      const page = await kit('markdown_menu', {})
      assert(page.next && page.next === page.items.length)
      const rest = await kit('markdown_menu', { offset: page.next })
      assert.equal(rest.items.length + page.items.length, 82)
      const first = { ...sample, node: match.node, replacement: 'function greet() { return "世界" }' }
      const second = { path: 'src/other.ts', node: method.node, replacement: 'greet() {\n    return "世界"\n  }' }
      const details = await kit('ast_detail', { path: sample.path + '\n' + second.path })
      const cls = details.nodes.find(n => n.kind === 'typescript-class')
      assert(cls && details.nodes.some(n => n.node === match.node))
      await assert.rejects(kit('patch', { ...second, node: cls.node }), /Only functions/)
      const sources = await kit('node_source', { nodes: [first, second].map(({ path, node }) => ({ path, node })) })
      assert.deepEqual(sources.nodes.map(n => n.node), [match.node, method.node])
      await assert.rejects(kit('patch', { patches: [first, first] }), /overlapping/)
      await assert.rejects(kit('patch', { patches: [first, { ...second, replacement: 'return 42' }] }), /complete function/)
      assert.equal(readFileSync(file, 'utf8'), code)
      denyWrite = true
      await assert.rejects(kit('patch', first), /probe-write-denied/)
      denyWrite = false
      assert.equal(readFileSync(file, 'utf8'), code)
      const saved = await kit('patch', { patches: [first, second] })
      assert.equal(saved.files.length, 2)
      assert.equal(readFileSync(file, 'utf8'), 'export ' + first.replacement + '\n')
      assert.equal(readFileSync(other, 'utf8'), original.replace('greet() { return "你好" }', second.replacement.replaceAll('\n', '\r\n')))
      const updated = saved.files.find(f => f.path === sample.path).nodes[0]
      assert.equal(updated.source, first.replacement)
      await assert.rejects(kit('patch', first), /stale/)
      await kit('patch', { ...first, node: updated.node, replacement: code.slice('export '.length) })
      assert.equal(readFileSync(file, 'utf8'), code + '\n')
      const similar = '// Example\nclass A {\n  f() { return 1 }\n}\nclass B {\n  f() { return 1 }\n}\n'
      writeFileSync(other, similar)
      const twins = await kit('ast_detail', { path: second.path, comment: true })
      assert(twins.nodes.some(n => n.comment === 'Example'))
      const methods = twins.nodes.filter(m => m.kind === 'typescript-method')
      assert.equal(methods.length, 2)
      const replacement = 'f() { return 2 }'
      await kit('patch', { path: second.path, node: methods.at(-1).node, replacement })
      assert.equal(readFileSync(other, 'utf8'), similar.replace('class B {\n  f() { return 1 }', 'class B {\n  ' + replacement))
      writeFileSync(file, code + '\nexport const x = 1')
      await assert.rejects(read(), /stale/)
      await assert.rejects(call('vulcan_codekit_ast_detail', { path: '../outside.ts' }), /Parent paths/)
      await assert.rejects(call('vulcan_codekit_repo_map', { path: cwd }), /workspace-relative/)
      const id = 'openvulcan.codekit'
      const mapTool = () => ctx.tools.getRegistration('vulcan_codekit_repo_map', agent)
      if (!ptc) {
        const step = await preStep(ctx, agent, signal)
        const initial = await step('/codekit')
        assert(!initial.entry && initial.slash?.source.name === guideName)
        await assert.rejects(call('skill', { name: guideName }))
        await store.setGuideMode(id, 'always')
        await waitFor(async () => (await instructions())?.invocation.modelInvocable)
        const always = await step('check')
        assert(always.entry && mapTool())
        assert.equal((await call('skill', { name: guideName })).content, (await getGuide()).content)
        await store.setGuideMode(id, 'manual')
        await waitFor(async () => !(await instructions())?.invocation.modelInvocable)
        assert(!(await step('check', [always.catalog])).entry)
        await store.setMode(id, 'repo_map', 'implicit')
        await waitFor(async () => !mapTool() && (await getGuide())?.content.includes('`repo_map`'))
        const request = { skill: guideName, action: 'repo_map', arguments: {} }
        const mixed = await step('check', [always.catalog])
        assert(mixed.entry && mixed.entry.description !== always.entry.description)
        assert.equal((await step('check', [mixed.catalog])).catalog.id, mixed.catalog.id)
        const dispatch = (args, scope) => call('vulcan_skills_call', args, scope)
        const list = async scope => (await dispatch({ operation: 'list' }, scope)).skills.find(s => s.skill === guideName)
        assert.deepEqual((await list()).actions, ['repo_map'])
        const query = { operation: 'describe', skill: guideName, action: 'repo_map' }
        const schema = (await dispatch(query)).parameters
        assert.equal(schema.type, 'object')
        assert(!(await getGuide()).content.includes(JSON.stringify(schema)))
        await assert.rejects(dispatch({ ...query, action: 'rg' }))
        await assert.rejects(dispatch({ ...query, arguments: {} }))
        await assert.rejects(dispatch({ ...query, operation: 'call' }))
        await assert.rejects(dispatch({ operation: 'list', skill: guideName }))
        await assert.rejects(dispatch({ ...request, operation: 'other' }))
        const minimal = await ctx.agents.create({
          sessionId: randomUUID(), meta: { cwd, agentPreset: 'minimal' },
          setup: async inner => { await ctx.agentPresets.mount(inner, 'minimal') },
        })
        try {
          assert(!ctx.tools.getAll(minimal.agent).some(t => t.name === 'skill'))
          assert.deepEqual((await list(minimal.agent)).actions, ['repo_map'])
          assert.deepEqual((await dispatch(query, minimal.agent)).parameters, schema)
          assert((await dispatch({ ...request, operation: 'call' }, minimal.agent)).languages.length)
        } finally {
          await minimal.dispose()
        }
        const release = ctx.skills.register({ name: guideName, description: 'shadow', content: 'shadow', source: 'runtime' })
        try {
          assert.equal(await list(), undefined)
          await assert.rejects(dispatch(query))
          await assert.rejects(dispatch({ ...request, skill: legacyGuideName(id) }))
        } finally {
          release()
        }
        deny = true
        await assert.rejects(call('vulcan_skills_call', request), /probe-denial/)
        deny = false
        assert((await dispatch({ ...request, skill: legacyGuideName(id) })).languages.some(l => l.name === 'TypeScript'))
        const bigCode = 'function large() { return "' + '文'.repeat(14000) + '" }'
        writeFileSync(file, bigCode)
        const bigNode = (await kit('ast_detail', sample)).nodes.find(node => node.kind === 'typescript-function')
        const big = await kit('node_source', { ...sample, node: bigNode.node })
        assert(big.truncated && big.bytes > Buffer.byteLength(bigCode))
        assert.equal(JSON.parse(readFileSync(big.locator, 'utf8')).source, bigCode)
        await store.setMode(id, 'patch', 'implicit')
        await waitFor(async () => (await getGuide())?.content.includes('`patch`'))
        const changed = await step('check', [mixed.catalog])
        assert(changed.entry && changed.entry.description !== mixed.entry.description)
        assert.deepEqual((await list()).actions.toSorted(), ['patch', 'repo_map'])
        const change = { ...request, action: 'patch', arguments: { ...first, node: bigNode.node } }
        denyWrite = true
        await assert.rejects(call('vulcan_skills_call', change), /probe-write-denied/)
        denyWrite = false
        assert.equal(readFileSync(file, 'utf8'), bigCode)
        await call('vulcan_skills_call', change)
        assert.equal(readFileSync(file, 'utf8'), first.replacement + '\n')
        await store.mutate(state => { state.skills[id].modes = Object.fromEntries(native.map(key => [key, 'implicit'])) })
        await waitFor(async () => native.every(key => !ctx.tools.getRegistration('vulcan_codekit_' + key, agent)))
        assert.deepEqual((await list()).actions.toSorted(), native.toSorted())
        assert.equal((await dispatch({ ...query, action: 'rg' })).parameters.type, 'object')
        assert((await step('check', [changed.catalog])).entry.description !== changed.entry.description)
        assert((await getGuide()).content.includes('vulcan_skills_call'))
        await store.mutate(state => { state.skills[id].modes = {} })
        await waitFor(mapTool)
        assert(!(await step('check', [changed.catalog])).entry)
        assert.equal((await instructions()).invocation.modelInvocable, false)
        await store.setGuideMode(id, 'default')
        await store.setEnabled(id, false)
        await waitFor(async () => !mapTool() && !await instructions())
        assert(!(await step('/codekit')).slash)
        if (!kitOnly) assert.equal(await list(), undefined)
        else assert(!ctx.tools.getRegistration('vulcan_skills_call', agent))
        const docs = path.join(store.home, 'guide-only')
        mkdirSync(docs)
        const manifest = { id: 'example.docs', name: 'Docs', description: 'Guide only', guide: 'SKILL.md',
          version: '1.0.0', protocol: '>=1.0.0 <2.0.0' }
        writeFileSync(path.join(docs, 'vulcan-skill.json'), JSON.stringify(manifest))
        writeFileSync(path.join(docs, 'SKILL.md'), '# Guide')
        await store.install(docs)
        const docName = 'vs-example-docs'
        const doc = async () => (await ctx.skills.list({ scope: agent, cwd, signal })).find(s => s.name === docName)
        await waitFor(async () => (await doc())?.invocation.modelInvocable)
        assert.equal((await call('skill', { name: docName })).content, '# Guide')
        await store.setGuideMode(manifest.id, 'manual')
        await waitFor(async () => (await doc())?.invocation.modelInvocable === false)
        assert.equal((await step('/' + docName)).slash.source.name, docName)
        await store.uninstall(manifest.id)
        await waitFor(async () => !await doc())
        await store.setEnabled(id, true)
        await waitFor(async () => mapTool() && await instructions())
      } else {
        await store.uninstall(id)
        await waitFor(async () => !mapTool() && !await instructions())
      }
    } finally {
      await dispose()
    }
  }

  ctx.effect(() => {
    const stop = msg => { if (msg === 'stop-probe') process.emit('SIGINT', 'SIGINT') }
    process.on('message', stop)
    const timer = setTimeout(() => {
      verify('standard').then(() => verify('ptc')).then(
        () => process.send({ type: 'codekit-probe', ok: true }),
        error => process.send({ type: 'codekit-probe', ok: false, error: error.stack }),
      )
    }, 1000)
    return () => {
      clearTimeout(timer)
      process.off('message', stop)
    }
  })
}
