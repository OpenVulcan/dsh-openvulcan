export interface Assistant {
  readonly logo: string
  openHub(tab: string, destination?: object): void
  openCoBot(): void
  openWorkflows(): void
}
export function installAssistant(ctx: unknown, logo: string, picker: {
  get(): import('../../model-manager/account-picker.tsx').PickerExtras | undefined
  subscribe(fn: () => void): () => void
}, notify: (kind: string, body: string, open: () => void) => void, workflows: (back: () => void, scope?: { id: string; group: boolean }) => import("react").ReactNode): Assistant

export function installMemory(ctx: unknown, logo:string, picker: Parameters<typeof installAssistant>[2]): {
  Page: import('react').ComponentType<any>; title():string
}
