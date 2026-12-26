import { brand } from './brands.ts'
import { codexId } from '../accounts/contracts.ts'
import openai from './icons/openai-compat-light.svg'
import codex from './icons/codex.svg'
import deepseek from './icons/deepseek.svg'
import anthropic from './icons/claude.svg'
import google from './icons/gemini.svg'
import vertex from './icons/vertex.svg'
import moonshotai from './icons/kimi-light.svg'
import minimax from './icons/minimax.svg'
import qwen from './icons/qwen.svg'
import xiaomi from './icons/xiaomi.png'
import xai from './icons/grok-light.svg'
import zai from './icons/zhipu.svg'
import opencode from './icons/opencode-go.svg'
import openrouter from './icons/openrouter.svg'
import stepfun from './icons/stepfun.svg'
import typesafe from './icons/typesafe.svg'
import design from './icons/open-design.svg'

// Reused from Vulcan Code's provider-icons. Never load provider-supplied markup or remote URLs.
// 复用 Vulcan Code 本地图标，不加载供应商传入的标记或远程地址。
const icons: Record<string, string> = { openai, [codexId]: codex, deepseek, anthropic, google,
  'google-vertex': vertex, moonshotai, minimax, 'qwen-token-plan': qwen, xiaomi, xai, zai,
  opencode, openrouter, stepfun, typesafe, 'open-design': design }

export function ProviderIcon({ id, name, size = 24 }: { id: string; name: string; size?: number }) {
  const key = Object.hasOwn(icons, id) ? id : brand(id, name).id
  const src = Object.hasOwn(icons, key) ? icons[key] : undefined
  return <span aria-hidden="true" style={{ width: size, height: size, flex: 'none', display: 'inline-grid',
    placeItems: 'center', borderRadius: 6, fontWeight: 600, fontSize: size * .54,
    background: src ? 'white' : 'color-mix(in srgb, currentColor 9%, transparent)' }}>
    {src ? <img alt="" src={src} width={size - 4} height={size - 4} style={{ objectFit: 'contain' }} />
      : Array.from(name.trim())[0]?.toUpperCase()}
  </span>
}
