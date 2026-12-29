import type { ModelSpec } from '../model-catalog/runtime.ts'
import type { Model } from '../core/catalog.ts'
import type { PlanWindow } from './windows.ts'

export const speedTiers = ['priority', 'fast', 'ultrafast'] as const
export type SpeedTier = typeof speedTiers[number]
export interface SpeedOptions { owner: string; tiers: SpeedTier[] }
export type SpeedPreference = { owner: string; tier: SpeedTier }
export interface PlanModel extends Model { window?: PlanWindow; spec?: ModelSpec; tiers?: SpeedTier[] }

export const planId = 'openvulcan-chatgpt'
export const planName = 'ChatGPT'
export const route = '/api/openvulcan/chatgpt/'
export const actions = ['status', 'start', 'cancel', 'refresh', 'disconnect'] as const
export type Action = typeof actions[number]

export interface PlanStatus {
  signedIn: boolean
  email?: string
  registrations: { id: string; email?: string }[]
  pending: boolean
  models: PlanModel[]
  unavailable: number
  problem?: string
  authorizationUrl?: string
}
