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
import go from './icons/opencode-go.svg'
import amazonBedrock from './icons/amazon-bedrock.svg'
import antLing from './icons/ant-ling.svg'
import azure from './icons/azure.svg'
import baseten from './icons/baseten.svg'
import cerebras from './icons/cerebras.svg'
import cloudflare from './icons/cloudflare.svg'
import fireworks from './icons/fireworks.svg'
import githubCopilot from './icons/github-copilot.svg'
import groq from './icons/groq.svg'
import huggingface from './icons/huggingface.svg'
import meta from './icons/meta.svg'
import mistral from './icons/mistral.svg'
import nvidia from './icons/nvidia.svg'
import together from './icons/together.svg'
import vercelAiGateway from './icons/vercel-ai-gateway.svg'
import opencode from './icons/opencode.svg'
import radius from './icons/radius.svg'
import commandcode from './icons/commandcode.svg'
import openrouter from './icons/openrouter.svg'
import stepfun from './icons/stepfun.svg'
import typesafe from './icons/typesafe.svg'
import tavily from './icons/tavily.svg'
import design from './icons/open-design.svg'
import tokenrhythm from './icons/tokenrhythm.svg'

// Bundle vetted icons locally. Never load provider-supplied markup or remote URLs.
// 内置经过核对的本地图标，不加载供应商传入的标记或远程地址。
const icons: Record<string, string> = { openai, [codexId]: codex, deepseek, anthropic, google,
  'google-vertex': vertex, moonshotai, minimax, qwen, 'qwen-token-plan': qwen, modelstudio: qwen, xiaomi, xai, zai,
  'opencode-go': go, 'cloudflare-ai-gateway': cloudflare, 'cloudflare-workers-ai': cloudflare,
  openrouter, tavily, stepfun, typesafe, tokenrhythm, 'open-design': design,
  'amazon-bedrock': amazonBedrock, 'ant-ling': antLing, azure, baseten, cerebras, cloudflare,
  fireworks, 'github-copilot': githubCopilot, groq, huggingface, meta, mistral,
  nvidia, together, 'vercel-ai-gateway': vercelAiGateway, opencode, radius, commandcode,
}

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
