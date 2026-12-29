import { createHash } from 'node:crypto'
import { speedTiers, type SpeedTier, type SpeedPreference, type SpeedOptions } from './contracts.ts'

export function readTiers(entry: Record<string, unknown>): SpeedTier[] {
  const ids = new Set(Array.isArray(entry.service_tiers)
    ? entry.service_tiers.map(t => t?.id)
    : entry.service_tiers === undefined && Array.isArray(entry.additional_speed_tiers) &&
      entry.additional_speed_tiers.includes('fast') ? ['priority'] : [])
  return speedTiers.filter(t => ids.has(t) && !(t === 'fast' && ids.has('priority')))
}

// A different sign-in on the same route must not inherit paid speed settings.
// 同一路由更换登录身份时，不继承此前账号的付费提速设置。
export function speeds(subject: string, tiers: SpeedTier[] = []): SpeedOptions {
  return { owner: createHash('sha256').update(subject).digest('hex'), tiers }
}

export function speedPayload(payload: Record<string, unknown>, choice: SpeedPreference | undefined, options: SpeedOptions) {
  const body = { ...payload }
  delete body.service_tier
  if (choice && choice.owner === options.owner) {
    if (!options.tiers.includes(choice.tier)) throw new Error('The selected speed is no longer available. Check model settings.')
    body.service_tier = choice.tier
  }
  return body
}
