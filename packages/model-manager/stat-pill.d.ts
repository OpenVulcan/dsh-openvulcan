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
