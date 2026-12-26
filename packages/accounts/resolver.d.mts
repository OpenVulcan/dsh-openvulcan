import type { PiAiProviderProfile, ResolvedPiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai'

export function resolveProfiles(providers: Record<string, PiAiProviderProfile>): Map<string, ResolvedPiAiProviderProfile>
