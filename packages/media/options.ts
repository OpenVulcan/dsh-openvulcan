import { extname } from 'node:path'
import type { ImageModel, ImagePrice } from '../model-catalog/runtime.ts'

type Params = Record<string, unknown>
type Model = ImageModel & { key?: string; pricing?: ImagePrice; accounts?: { account: string; label: string }[] }
export type Format = ImageModel['formats'][number]
const sizeRules = { multiple: 16, maxEdge: 3840, maxRatio: 3, minPixels: 655360, maxPixels: 8294400 }
const backgrounds = ['auto', 'opaque', 'transparent']
const promptLimit = 32000
const maxCompression = 100
const common = ['action', 'model', 'prompt', 'output', 'quality', 'size', 'background', 'output_format', 'output_compression']

function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Expected a non-empty ' + field + '.')
  return value
}

export function formatOf(path: string): Format {
  const ext = extname(path).slice(1).toLowerCase()
  if (ext === 'jpg') return 'jpeg'
  if (ext === 'png' || ext === 'jpeg' || ext === 'webp') return ext
  throw new Error('Use a PNG, JPEG or WebP filename.')
}

function sizeAllowed(size: string) {
  if (size === 'auto') return true
  const match = /^([1-9]\d{1,3})x([1-9]\d{1,3})$/.exec(size)
  if (!match) return false
  const w = Number(match[1])
  const h = Number(match[2])
  const { multiple, maxEdge, maxRatio, minPixels, maxPixels } = sizeRules
  return w % multiple === 0 && h % multiple === 0 && Math.max(w, h) <= maxEdge
    && Math.max(w, h) <= maxRatio * Math.min(w, h) && w * h >= minPixels && w * h <= maxPixels
}

function allowedKeys(p: Params, keys: string[]) {
  if (Object.keys(p).some(k => !keys.includes(k))) {
    throw new Error('Unexpected image option. Use help for the selected model and action.')
  }
}

export function imageHelp(p: Params, models: Model[], preferred?: string) {
  allowedKeys(p, ['model', 'action'])
  const selected = models.filter(m => (p.model === undefined || m.id === p.model)
    && (p.action === undefined || m.actions.some(a => a === p.action)))
  if (!selected.length) throw new Error('No matching image model or action in the installed catalog.')
  return {
    provider: 'openai', credential: 'Official OpenAI API key. Account permissions apply.',
    run: { required: ['action', 'model', 'prompt', 'output'], maxPromptCharacters: promptLimit,
      account: 'When multiple accounts are listed, specify the user-selected account ID. Never switch accounts on failure.',
      output: 'One new workspace-relative file. Extension selects the format. Never overwrite.',
      size: { syntax: 'auto or WIDTHxHEIGHT', ...sizeRules }, background: backgrounds,
      output_format: 'Must match output extension. Transparent backgrounds require PNG or WebP.',
      output_compression: 'JPEG and WebP only, integer 0-' + maxCompression,
      edit: 'images is an ordered array of workspace-relative PNG, JPEG or WebP files. The first is the target. Optional mask or markup must be a matching transparent PNG. Never send URLs or base64 as paths.',
    },
    models: selected.map(m => ({
      accounts: m.accounts,
      ...(preferred && m.key === preferred && { preferred: true }),
      model: m.id, pricing: m.pricing ?? null, actions: m.actions, quality: m.quality, output_format: m.formats,
      ...(m.complexity && { complexity: m.complexity }),
      ...(m.actions.includes('edit') && { edit: { images: [1, m.maxImages], mask: m.mask, markup: m.markup } }),
    })),
  }
}

export function imageOptions(p: Params, models: Model[]) {
  const spec = models.find(m => m.id === p.model)
  const { action } = p
  if (!spec || (action !== 'generate' && action !== 'edit') || !spec.actions.includes(action)) {
    throw new Error('Unknown image model or action. Check image_gen help.')
  }
  const keys = [...common]
  if (spec.complexity) keys.push('complexity')
  if (action === 'edit') {
    keys.push('images')
    if (spec.mask) keys.push('mask')
    if (spec.markup) keys.push('markup')
  }
  allowedKeys(p, keys)
  const output = text(p.output, 'output path')
  const format = formatOf(output)
  const prompt = text(p.prompt, 'prompt')
  if (prompt.length > promptLimit * 2 || [...prompt].length > promptLimit) throw new Error('Image prompt exceeds the character limit.')
  if (!spec.formats.includes(format) || (p.output_format !== undefined && p.output_format !== format)) {
    throw new Error('Unsupported or mismatched output format.')
  }
  const body: Params = { model: spec.id, prompt, n: 1, output_format: format }
  for (const [field, values] of [['quality', spec.quality], ['background', backgrounds], ['complexity', spec.complexity]] as const) {
    if (p[field] === undefined) continue
    if (!values?.includes(text(p[field], field))) throw new Error('Unsupported image ' + field + '.')
    body[field] = p[field]
  }
  if (format === 'jpeg' && body.background === 'transparent') throw new Error('JPEG cannot be transparent.')
  if (p.size !== undefined) {
    if (!sizeAllowed(text(p.size, 'image size'))) throw new Error('Invalid image size. Check image_gen help.')
    body.size = p.size
  }
  const compression = p.output_compression
  if (compression !== undefined) {
    if (format === 'png' || typeof compression !== 'number' || !Number.isInteger(compression)
      || compression < 0 || compression > maxCompression) throw new Error('Invalid output compression.')
    body.output_compression = compression
  }
  const sources: string[] = []
  if (action === 'edit') {
    if (!Array.isArray(p.images) || !p.images.length || p.images.length > spec.maxImages) {
      throw new Error('Invalid edit image count. Check image_gen help.')
    }
    for (const file of p.images) sources.push(text(file, 'image path'))
  }
  if (p.mask !== undefined && p.markup !== undefined) throw new Error('Choose either mask or markup.')
  const overlay = p.mask !== undefined ? 'mask' : p.markup !== undefined ? 'markup' : undefined
  const overlayPath = overlay && text(p[overlay], overlay + ' path')
  if (overlayPath && formatOf(overlayPath) !== 'png') throw new Error('An overlay must be PNG.')
  return { action, output, format, body, sources, overlay, overlayPath, pricing: spec.pricing }
}
