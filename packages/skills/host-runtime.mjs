import path from 'node:path'
import { SkillError, dispatcherName, providerName } from 'vulcanskills/core'
import { sessionTools } from './native-execution.mjs'

const documentActions = new Map([
  ['document_convert', ['document_convert']],
  ['document_recalculate', ['document_recalculate']],
  ['document_render', ['document_render']],
  ['pptx_export_preview', ['document_convert', '.pptx', 'pdf']],
  ['xlsx_recalculate', ['document_recalculate', '.xlsx', 'xlsx']],
  ['pdf_ocr_pages', ['document_render', '.pdf']],
])
const missing = message => new SkillError('host_runtime_unavailable', message)

// Only activate the bundled office provider, never a same-named project skill.
// 只联动内置 office，避免同名项目技能接管调用。
async function activate(ctx, exec, cwd, call, signal) {
  if (!ctx.tools.getRegistration('skill', exec.agent)) return false
  const candidates = await ctx.skills.list({ scope: exec.agent, cwd, signal })
  const office = candidates.find(item => item.name === 'office')
  if (office?.provider !== 'dsh-office' || !office.invocation.modelInvocable) return false
  const guide = await call('skill', { name: 'office' }, signal)
  return guide?.provider === 'dsh-office'
}

// A native step freezes its declared tools. Load Office alongside the Work guide
// so the next model step sees the original DSH tools without a profile rewrite.
// 原生步骤的工具声明已固定。在加载 Work 指引时联动 Office，下一步即可使用，保持用户配置不变。
export function attachOffice(ctx, currentGuide, workVisible) {
  // Hint once per agent and guide revision. Nested Office activation needs no round trip.
  // 同一会话的同一指引版本只提示一次，Work 内部联动 Office 时无需反向提示。
  const seen = new WeakMap()
  async function suggestWork(exec, result, decision, guide) {
    const { agent } = exec
    if (exec.parent || !guide?.hidden.size || decision.content !== undefined || 'value' in decision ||
        seen.get(agent) === guide.candidate.locator || ctx.workingDirectory.host(agent.session) ||
        !ctx.tools.get('load_workspace_dependencies', agent)) return decision
    const dispatcher = ctx.tools.get(dispatcherName, agent)
    if (!dispatcher || (exec.toolStep && !exec.toolStep.declares(dispatcher)) ||
        !await workVisible(exec) || currentGuide() !== guide ||
        seen.get(agent) === guide.candidate.locator) return decision
    seen.set(agent, guide.candidate.locator)
    return { ...decision, content: [...result.content, {
      type: 'text',
      text: 'For script-free form filling, spreadsheet checks or document edits, load skill "vulcan-work" if not already loaded. Its structured reads work without image input.',
    }] }
  }

  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    if (decision.kind !== 'accept' || result.isError || exec.name !== 'skill' || !exec.agent) return decision
    const guide = currentGuide()
    if (!guide) return decision
    try {
      if (result.value?.provider === 'dsh-office' && result.value.name === 'office') {
        return await suggestWork(exec, result, decision, guide)
      }
      if (result.value?.provider !== providerName || result.value.name !== 'vulcan-work') return decision
      seen.set(exec.agent, guide.candidate.locator)
      if (ctx.tools.getRegistration('document_convert', exec.agent)) return decision
      const cwd = await ctx.workingDirectory.ensure(exec.agent, exec.signal)
      await activate(ctx, exec, cwd, await sessionTools(ctx, exec), exec.signal)
    } catch (error) {
      if (exec.signal.aborted) throw error
      // Basic document operations do not require the optional Office converter.
      // 基本读写不依赖 Office 转换服务。
      ctx.logger.warn('Vulcan Work: Office integration unavailable: ' + error.message)
    }
    return decision
  })
}

// Receipts stay in the agent, outside tool arguments and model-visible results.
// 凭据仅留在当前 Agent 内，不通过调用参数或模型可见的结果传递。
const stages = new WeakMap()
const stageConsumers = new Map([
  ['pdf_fill_form', 'pdf_compose'],
  ['xlsx_recalculate', 'xlsx_edit'],
  ['document_recalculate', 'xlsx_edit'],
])

function lookupStage(agent, record, tool, args) {
  const entry = stages.get(agent)?.get(args.path)
  if (entry && entry.digest === record.digest && entry.producer === stageConsumers.get(tool)) {
    return { stage_identity: entry.identity }
  }
}

// Continue only the official read-only batch. Every page goes through the same
// validated runtime binding and sandbox, before DSH retains the full result.
// 仅续读官方只读批次。每页沿用原校验与沙箱，合并后再交给 DSH 保存完整结果。
export async function callScript(runtime, record, tool, args, context) {
  const call = input => runtime.call(record.id, tool, input, context)
  let page = await call(args)
  if (record.id !== 'openvulcan.work' || record.source.kind !== 'official' ||
      tool !== 'document_readback' || page?.next_file === undefined) return page
  const results = []
  let start = args.start_file ?? 1
  while (true) {
    const next = page?.next_file ?? args.files.length + 1
    if (!Number.isInteger(next) || next <= start || next > args.files.length + 1 ||
        !Array.isArray(page?.results) || page.results.length !== next - start ||
        page.results.some((item, index) => item?.path !== args.files[start - 1 + index].path)) {
      throw new SkillError('invalid_result', 'Work returned an inconsistent readback page.')
    }
    results.push(...page.results)
    if (next > args.files.length) break
    context.signal?.throwIfAborted()
    start = next
    page = await call({ ...args, start_file: start })
  }
  return { results, failed: results.filter(item => item.error).length, next: page.next }
}

export function acceptWorkResult(agent, record, tool, args, value) {
  if (record.id !== 'openvulcan.work' || record.source.kind !== 'official') return value
  if (args.intermediate === true && (tool === 'pdf_compose' || tool === 'xlsx_edit') &&
      value?.intermediate === true && typeof value.stage_identity === 'string') {
    const { stage_identity: identity, ...visible } = value
    let entries = stages.get(agent)
    if (!entries) stages.set(agent, entries = new Map())
    entries.set(value.output_path, { identity, digest: record.digest, producer: tool })
    return visible
  }
  if (value?.intermediate_removed === true && lookupStage(agent, record, tool, args)) {
    stages.get(agent).delete(args.path)
  }
  return value
}

export function hostRuntime(ctx, exec, cwd, tools = sessionTools, onImages) {
  let pipeline
  const call = async (...args) => (await (pipeline ??= tools(ctx, exec)))(...args)
  const registered = name => ctx.tools.getRegistration(name, exec.agent)
  return {
    async resolveHostRuntime({ host, language, signal }) {
      if (host !== 'dsh' || !['python', 'node'].includes(language)) throw missing('Unsupported host runtime.')
      if (ctx.workingDirectory.host(exec.agent.session)) throw missing('DSH desktop skills require a local workspace.')
      if (!registered('load_workspace_dependencies')) {
        throw missing('DSH desktop workspace dependencies are unavailable in this session. Check the desktop runtime and active preset.')
      }
      const paths = await call('load_workspace_dependencies', {}, signal)
      return { host, interpreter: paths[language], packages: language === 'python' ? paths.pythonDistributions : undefined }
    },

    async hostContext({ record, tool, args, signal }) {
      if (record.source.kind !== 'official' || record.id !== 'openvulcan.work') return
      const stage = lookupStage(exec.agent, record, tool.id, args)
      const operation = documentActions.get(tool.id)
      if (!operation) return stage
      const [name, extension, fixedFormat] = operation
      const format = fixedFormat ?? args.format
      if (!path.isAbsolute(args.path) || (extension && path.extname(args.path).toLowerCase() !== extension)) {
        throw new SkillError('invalid_arguments', 'Expected an absolute local document path' + (extension ? ' ending in ' + extension : '') + '.')
      }
      if (format && args.output_path && (!path.isAbsolute(args.output_path) || path.extname(args.output_path).toLowerCase() !== '.' + format)) {
        throw new SkillError('invalid_arguments', 'Output path must be absolute and match the requested format.')
      }
      if (name === 'document_render' && ((args.output_path && (!path.isAbsolute(args.output_path) ||
          path.extname(args.output_path).toLowerCase() !== '.png')) || (args.output_dir && !path.isAbsolute(args.output_dir)))) {
        throw new SkillError('invalid_arguments', 'Use an absolute PNG path or an absolute output directory.')
      }
      if (!registered(name)) {
        if (!await activate(ctx, exec, cwd, call, signal) || !registered(name)) {
          throw missing('DSH Office tools are unavailable. Load the bundled office skill in Standard or PTC mode.')
        }
        const step = exec.toolStep
        const program = exec.parent && ctx.tools.get('run_code', exec.agent)
        if (step && !step.declares(registered(name)) && !(program && step.declares(program))) {
          throw new SkillError('office_activated', 'Office has been activated. Retry this action in the next step.')
        }
      }
      if (format) {
        const params = { input: args.path, format }
        if (args.sheet !== undefined) params.sheet = args.sheet
        const value = await call(name, params, signal)
        if (value.format !== format || typeof value.file !== 'string' || !path.isAbsolute(value.file)) {
          throw new SkillError('invalid_result', 'DSH did not return the expected converted file.')
        }
        return { ...stage, file: value.file, format, pageCount: value.pageCount, missingFonts: value.missingFonts }
      }
      const ocr = tool.id === 'pdf_ocr_pages'
      const params = { input: args.path }
      if (ocr) {
        const count = args.end_page - args.start_page + 1
        if (!Number.isSafeInteger(count) || count < 1 || count > 3) {
          throw new SkillError('invalid_arguments', 'Select one to three consecutive PDF pages.')
        }
        params.pages = Array.from({ length: count }, (_, index) => args.start_page + index)
        params.dpi = 160
      } else {
        for (const key of ['pages', 'sheet', 'range', 'dpi', 'renderer']) {
          if (args[key] !== undefined) params[key] = args[key]
        }
      }
      // Respect the final content after host policy filters, including for OCR.
      // 只使用宿主策略最终允许返回的附件，OCR 同样受此限制。
      let approved = new Map()
      const rendered = await call(name, params, signal, content => {
        approved = new Map(content.filter(block => block.type === 'image')
          .map(block => [block.attachment.attachmentId, block]))
      })
      const attachments = ctx.get('attachments')
      const selected = ocr ? params.pages.map(page => rendered.images.find(item => item.page === page)) : rendered.images
      if (!selected?.length) throw missing('DSH returned no rendered images.')
      const images = selected.map(image => {
        const ref = approved.get(image?.attachmentId)
        const file = ref && attachments?.imageHostPath(ref.attachment)
        if (!file || !path.isAbsolute(file)) throw missing('Rendering requires local DSH image attachments.')
        const { page, sheet, range, width, height } = image
        return { page, sheet, range, width, height, path: file }
      })
      if (!ocr) onImages?.(rendered.images.map(image => approved.get(image.attachmentId)))
      return { pageCount: rendered.pageCount, dpi: rendered.dpi, renderer: rendered.renderer,
        missingFonts: rendered.missingFonts, images }
    },
  }
}
