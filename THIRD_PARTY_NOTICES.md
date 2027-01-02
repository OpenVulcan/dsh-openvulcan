# Qianwen Token Plan usage

Device authorization and personal plan protocol reference from
https://github.com/Ychris12138/dsh-usage-stats (lib/qianwen-token-plan.js).

MIT License

Copyright (c) 2026 dsh-usage-stats contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

# Provider icons

Provider names and marks belong to their respective owners. The Pi mark identifies the Pi Radius gateway and comes from https://pi.dev/favicon.svg. CommandCode comes from the local Vulcan Code icon set.

The following SVG assets are from OpenCode, packages/ui/src/assets/icons/provider, with local filenames listed first.

amazon-bedrock, ant-ling (bailing), azure, baseten, cerebras, cloudflare (cloudflare-ai-gateway), fireworks (fireworks-ai), github-copilot, groq, huggingface, meta (llama), mistral, nvidia, together (togetherai), vercel-ai-gateway (vercel), opencode.

MIT License

Copyright (c) 2025 opencode

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Dubias / lmfpd-sdk

The optional model detection component uses the unmodified TypeScript and shared scoring code from
[Dubias](https://github.com/Ikaleio/dubias), MIT, copyright (c) 2026 xqy2006.
The bundled decoder is fzstd 0.1.1, MIT, copyright (c) 2020 Arjun Barrett.
Image sampling uses Dubias's prompt renderer and its Noto Sans CJK SC subset (SIL OFL 1.1,
copyright embedded in lib/prompt-font.otf, full license in lib/prompt-font-LICENSE.txt). It includes opentype.js 1.3.4
(MIT, copyright (c) 2020 Frederik De Bleser, see lib/opentype-LICENSE.txt), which uses
tiny-inflate by Devon Govett and the codepointat polyfill by Mathias Bynens.
See lib/dubias.json for the source revision and lib/dubias-LICENSE.txt and lib/fzstd-LICENSE.txt
for the full licenses. Reference data is downloaded separately from the SDK's official sources.

## DSH CoBot

Selected components adapted from [PersistentJZH/dsh-cobot](https://github.com/PersistentJZH/dsh-cobot/tree/8f229903d38124af2d4b638e3156f3ad899ba71c), v3.4.1. Includes the assistant runtime, workspace dispatch and worktrees, chat and groups, scheduling, memory, skills, connectors, approvals, activity and usage, translations and interface styles. OpenVulcan adapts these for its DSH integration, model selection, scoped storage and user interface. The desktop pet and mobile relay are excluded.

MIT License

Copyright (c) 2026 PersistentJZH

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Git and worktree integration

Adapted from @deepseek-ai/dsh-experimental-client-ui-forge and
@deepseek-ai/dsh-experimental-worktree (DeepSeek Harness).

MIT License

Copyright (c) 2026 DeepSeek

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
