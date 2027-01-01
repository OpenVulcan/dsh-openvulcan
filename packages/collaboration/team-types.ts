import type { ImageBlock } from '@deepseek-ai/dsh-llm'
import type { Role, Route, Meter } from './contracts.ts'

export const caps = {
  rooms: 32,
  members: 12,
  targets: 16,
  rounds: 24,
  assignments: 48,
  history: 500,
  alarms: 64,
  roomChars: 512000,
  lagMs: 300000,
  maxMinutes: 525600,
  images: 4,
  bytes: 8 * 1024 * 1024,
  recall: 100,
  interval: 60_000,
  check: 10_000,
  snippet: 1800,
  window: 16000,
}
export type Target = { id: string; root: string }
export type Preference = 'economy' | 'balanced' | 'quality'
export type Channel = 'web' | 'feishu' | 'github'
export type Room = {
  crewId?: string
  grants: Partial<Record<Channel, string>>
  id: string
  title: string
  members: string[]
  targets: Target[]
  workers: string[]
  pool: string[]
  preference: Preference
  automatic: boolean
  rounds: number
  assignments: number
  memory: boolean
  pinned?: boolean
  tags?: string[]
  proposal?: { title: string; members: { name: string; instruction: string }[]; route: Route; actor: string }
  suggestion?: { text: string; minutes: number; every: number; actor?: string }
  created: number
  revision: number
  messages: ChatLine[]
  notes: Memo[]
  plan?: string
  unread?: boolean
  digests?: { id: string; summary: string }[]
  active?: Goal
  archived?: boolean
}
export interface Goal {
  id: string
  question: string
  actor: string
  roleSnapshots: Role[]
  rounds: number
  calls: number
  state: 'running' | 'waiting' | 'blocked' | 'done' | 'cancelled' | 'interrupted'
  stalled?: string[]
  taskIds: string[]
  started: number
  usage: Meter
  images?: ImageBlock[]
  context?: string
  discuss?: string[]
  previousTask?: string
  sources?: Channel[]
  readOnly?: boolean
  signal?: string
}
export interface ChatLine {
  id: string
  goal?: string
  actor?: string
  kind: 'user' | 'assistant' | 'system' | 'announcement' | 'receipt' | 'notice'
  body: string
  time: number
  task?: string
  imageCount?: number
  sources?: Channel[]
  withdrawn?: boolean
  personal?: string
  route?: Route
  meter?: Meter
}
export type Memo = { id: string; text: string; source: string; updated: number; active: boolean }
export type Alarm = {
  id: string
  room: string
  text: string
  due: number
  every: number
  actor?: string
  profile?: Role
  fail?: boolean
}
export type Personal = { actor: string; text: string; id: string; route: Route }
export type TeamData = { rooms: Room[]; alarms: Alarm[]; personal?: Personal[] }
export type ChatView = Omit<Room, 'active' | 'grants'> & {
  personal?: Personal
  channels: Channel[]
  active?: Omit<Goal, 'roleSnapshots'>
  preview?: string
  progress?: string
}
export type TeamView = { rooms: ChatView[]; alarms: Alarm[] }
