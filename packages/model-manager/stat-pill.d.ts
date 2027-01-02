declare module 'openvulcan:stat-pill' {
  import type { ComponentType, ReactNode } from 'react'

  export const statStyles: string
  export const dialogCss: { details: string; route: string }
  export const DialogPill: ComponentType<{
    stat: 'openvulcan'
    icon: ReactNode
    label: ReactNode
    text: string
    title: string
    titleValue?: string
    children: ReactNode
  }>
}

declare module 'openvulcan:context-meter' {
  import type { ComponentType, ReactNode } from 'react'
  export const statStyles: string
  export const ContextDetails: ComponentType<{
    context: { usedTokens: number; contextWindow: number }
    reading: string; percent: number; marker: ReactNode
    breakdown?: { systemTokens: number; toolsTokens: number; messageTokens: number }
    t(key: string, args?: { value?: string; percent?: string }): string
  }>
}
