// Refresh the vendored UI kit from a local Vulcan Code checkout. Not a build dependency.
// 从本机 Vulcan Code 取回样式和滑动页签，正常构建无需另一个仓库。
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const src = resolve(process.argv[2] ?? '../vulcan-code', 'apps/vulcan-code-web/src')
const read = file => readFileSync(resolve(src, file), 'utf8').replaceAll('\r\n', '\n')
const stylesheet = name => read('ui-kit/styles/' + name + '.css')
const notice = 'Generated from Vulcan Code by scripts/sync-vulcan.mjs. / 由 Vulcan Code 同步生成。'
function between(source, start, end) {
  const from = source.indexOf(start)
  const until = source.indexOf(end, from + start.length)
  if (from < 0 || until < 0) throw new Error('Review upstream boundaries: ' + start + ', ' + end)
  return source.slice(from, until).trim()
}
const layout = read('components/workspace/workspace-directory-layout.tsx')
const hooks = between(layout, '// useTabStripOverflow ', '// PageTabOption describes')
  .replaceAll('function use', 'export function use').replaceAll('RefObject<HTMLDivElement', 'RefObject<HTMLElement')
const selector = layout.match(/^const ACTIVE_TAB_ROW_SELECTOR = .+$/m)?.[0]
if (!selector || !hooks.endsWith('}')) throw new Error('Review the tab strip hooks')
writeFileSync('packages/settings/tabstrip.ts', '// ' + notice + '\nimport { useLayoutEffect, type RefObject } from "react";\n\n' + selector + '\n\n' + hooks + '\n')

const panel = read('components/product/usage/usage-panel.tsx')
const overview = read('components/public-ai/credential-usage-overview.tsx')
const meter = [
  '// ' + notice,
  'import type { CSSProperties } from "react"',
  between(panel, '// USAGE_METER_CELLS ', '// UsageMetric renders'),
  between(overview, '// USAGE_CRITICAL_PERCENT ', '// usageWindowPercentage returns'),
  between(overview, '// usageResetDuration renders', '// miniMaxBucketOrder keeps').replace('function usageResetDuration', 'export function usageResetDuration'),
]
writeFileSync('packages/model-manager/usage-meter.tsx', meter.join('\n\n') + '\n')

// Only select the elements rendered by this adapter; don't copy page-global resets.
// 只提取实际挂载的组件规则，不引入全局重置。
const groups = {
  'page-kit': 'atmosphere page-tabs tabstrip tabstrip-ink',
  'features/settings-pages': 'mcat-search mcat-filter-summary mcat-catalog mcat-catalog-heading mcat-catalog-row mcat-id mcat-modality-summary mcat-modality-group mcat-modality-icon',
  primitives: 'switch meter',
  pickers: 'mr-block mr-head-row mr-heading mr-eyebrow mr-title mr-default mr-reset mr-slider mr-rail mr-fill mr-stop mr-thumb mr-labels mr-label',
  cards: 'usage-row usage-name usage-value usage-reset usage-windows usage-bucket',
  'features/model-services': ('page shell body main dot rail rail-search rail-sections rail-heading rail-row rail-name rail-meta rail-foot ' +
    'tag-chip head head-actions head-title section section-title section-bar models scope ' +
    'accounts account account-top account-name account-default account-error chip chip-row usage usage-facts usage-note usage-quota ' +
    'account-foot account-actions account-shortcuts status account-controls scope-button select-cell bulk-bar bulk-group catalog-status').split(' ').map(key => 'ms-' + key).join(' '),
}
const tokens = stylesheet('tokens')
const result = ['/* ' + notice + ' */', 'html[data-ov-skin] div:has(> [data-shell-overlay]):has(> div > [data-global-panel] [data-ov-settings]) {',
  '  --vk-unit: var(--ov-ui-control);']
for (const token of 'u bw fs-lg fs-xl h-md h-lg focus-w ease t-fast t-med'.split(' ')) {
  const declaration = tokens.match(new RegExp('^  --vk-' + token + ': [^;]+;', 'm'))?.[0]
  if (!declaration) throw new Error('Missing Vulcan Code token: ' + token)
  result.push(declaration.replace(/\b([\d.]+)rem/g, 'calc($1 * var(--vk-unit))'))
}
// Keep the host's navigation dimensions and type scale across skin changes.
// 导航栏尺寸和字号由同一份宿主设置页样式提供，主题只同步选中和悬停效果。
result.push('}', 'html[data-ov-skin] [data-ov-settings] {')
const shell = stylesheet('shell')
for (const state of [':hover', '[aria-current="page"]']) {
  const rule = shell.split('\n').find(line => line.startsWith('.vk-nav-item' + state + ' {'))
  if (!rule || !rule.endsWith('}')) throw new Error('Missing Vulcan navigation state: ' + state)
  result.push('  ' + rule)
}
const picker = ['/* ' + notice + ' */', '[data-model-menu] .ov-reasoning {']
const cards = ['/* ' + notice + ' */', ':is([data-ov-settings] .ov-models, [data-ov-usage-tip]) {']
for (const [sheet, list] of Object.entries(groups)) {
  const css = stylesheet(sheet).split(sheet === 'features/model-services' ? '\n@container ' : '\0')[0].replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = [...css.matchAll(/(?:^|\n)(\.vk-([\w-]+)[^{}]*\{[^{}]*\})/g)]
  const names = new Set(list.split(' '))
  if (sheet !== 'pickers') result.push('  /* ui-kit/styles/' + sheet + '.css */')
  const copied = new Set()
  for (const [, rule, name] of rules) {
    const selectors = rule.split('{')[0].split(/,\n(?=\.vk-)/).map(part => part.match(/^\.vk-([\w-]+)/)?.[1])
    if (!selectors.every(key => names.has(key))) continue
    for (const key of selectors) copied.add(key)
    // Vulcan uses a 13px rem; keep Harness's document root intact.
    // 将原先以 13px 为基准的 rem 限制在插件内。
    const target = sheet === 'pickers' ? picker : /^(meter|usage-|mcat-modality-|ms-(account|chip|usage|status|scope-button|select-cell|bulk-|catalog-status))/.test(name) ? cards : result
    target.push(rule.replace(/\b([\d.]+)rem/g, 'calc($1 * var(--vk-fs-md))').replace(/^/gm, '  ').trimEnd())
  }
  for (const name of names) if (!copied.has(name)) throw new Error('Missing style: ' + name)
}
picker.push('}')
// Use the same popover entrance and pane transitions on the host's persistent menu.
// 宿主复用同一个选模浮层，打开时下移，进入列表和返回时只淡入新内容。
const primitives = stylesheet('primitives')
const motion = between(primitives, '@keyframes vk-drop {', '@keyframes vk-drawer-in {')
  .replaceAll('@keyframes vk-', '@keyframes ov-picker-')
const property = (css, selector, name) => {
  const rule = between(css, selector + ' {', '}')
  const value = rule.match(new RegExp('\\b' + name + ': ([^;]+);'))?.[1]
  if (!value) throw new Error('Missing Vulcan property: ' + selector + ' ' + name)
  return value.replace(/^vk-/, 'ov-picker-')
}
const pickers = stylesheet('pickers')
picker.push(motion, '@media (prefers-reduced-motion: no-preference) {',
  '  [data-model-menu]:has(.ov-menu-model, .ov-picker-row, .ov-picker-message, [role=menu][id$="-models"]) {',
  ...result.filter(line => /^  --vk-(?:ease|t-fast|t-med):/.test(line)).map(line => '  ' + line),
  '    transition: ' + property(pickers, '.vk-pop.vk-mr-pop', 'transition') + ';',
  '    animation: ' + property(primitives, '.vk-pop', 'animation') + ';',
  '    > * { animation: ' + property(pickers, '.vk-mr-pane', 'animation').replace(/ both$/, ' backwards') + '; }',
  '  }', '}')
const stats = stylesheet('stats')
picker.push('[role="dialog"]:has(> .ov-quick-nodes) {',
  '  width: ' + property(stats, '.vk-stats[data-width="wide"]', 'width') + ';',
  between(primitives, '.vk-seg {', '.vk-chip-group {').replace(/^/gm, '  '),
  between(stats, '.vk-ctx-window {', '.vk-ctx-failure {').replace(/^/gm, '  '),
  '}')
writeFileSync('packages/model-manager/vulcan-picker.css', picker.join('\n').replace(/ +$/gm, '') + '\n')
cards.push('}')
writeFileSync('packages/model-manager/vulcan-cards.css', cards.join('\n').replace(/ +$/gm, '') + '\n')
result.push('}')
// Keep Harness's virtualized list, keyboard navigation and preview position. Adapt
// the Vulcan tick and card rules to the semantic attributes of TurnNavigator.
// 保留宿主虚拟列表、键盘和预览定位，只把 Vulcan 刻度和卡片映射到宿主语义节点。
const conversation = stylesheet('conversation')
const turnRail = 'html[data-ov-skin] nav[aria-label]:has(> div > div > button[data-index][aria-label])'
const turnCard = '> [role="tooltip"][style*="--turn-preview-center"]'
const turns = between(conversation, '.vk-prompt-nav-line {', '.vk-prompt-nav-preview[data-empty=')
  .replaceAll('.vk-prompt-nav-tick[aria-current="true"]', 'button[data-index]:where([aria-current="true"])')
  .replaceAll('.vk-prompt-nav-tick', 'button[data-index]')
  .replaceAll('.vk-prompt-nav-rail:hover .vk-prompt-nav-line', '&:hover button[data-index]::before')
  .replaceAll('.vk-prompt-nav-rail', '&')
  .replaceAll(' .vk-prompt-nav-line', '::before')
  .replace('.vk-prompt-nav-line', 'button[data-index]::before')
  .replaceAll('.vk-prompt-nav-card', turnCard)
  .replaceAll('.vk-prompt-nav-title', turnCard + ' > :first-child')
  .replaceAll('.vk-prompt-nav-preview', turnCard + ' > :nth-child(2)')
  .replace('calc(100% - 48px)', 'calc(100vw - 48px)')
result.push(turnRail + ' {',
  ...result.filter(line => /^  --vk-(?:u|bw|ease|t-fast):/.test(line)),
  '  --vk-unit: 13px; --vk-fs-sm: var(--vk-unit); --vk-fs-xs: 12px;',
  '  --vk-raised: var(--dsw-alias-bg-layer-2); --vk-shadow-2: var(--dsw-shadow-lv3);',
  '  --vk-lh-ui: ' + property(tokens, ':root', 'vk-lh-ui') + ';',
  ...between(conversation, '.vk-prompt-nav {', '.vk-prompt-nav-rail {').split('\n').filter(line => /^  --vk-pn-(rest|active|comb|focus):/.test(line)),
  '  --turn-preview-height: calc(var(--vk-fs-sm) * 3 + var(--vk-fs-xs) * 9 + 28px);',
  '  button[data-index]::before { transform: translateY(-50%); }',
  turns.replace(/^/gm, '  '),
  '  ' + turnCard + ' > :nth-child(2) { margin-top: 0; }',
  '  @media (prefers-reduced-motion: reduce) { button[data-index]::before { transition: none; } }',
  '}')
writeFileSync('packages/theme/vulcan-kit.css', result.join('\n').replace(/ +$/gm, '').replace(/\n{3,}/g, '\n\n') + '\n')
