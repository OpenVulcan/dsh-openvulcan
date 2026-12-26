import type { Directory } from '../harness/directory.ts'
import { UsageStore } from './usage-store.ts'

interface Navigation {
  get(name: 'settingsNavigation'): { open(target: { section: string }): void } | undefined
  slots: {
    entries(name: 'sidebar.settings'): {
      store?: { create(): { actions: { openSection(section: string): void } } }
    }[]
  }
}

export class ModelWorkspace {
  readonly usage = new UsageStore()
  target?: { service: string; selection: Directory['default'] }
  last?: { brand: string; service: string; account: string }

  constructor(private readonly ctx: Navigation) {}

  open(service: string | undefined, selection: Directory['default'] | null) {
    this.target = service && selection ? { service, selection } : undefined
    const navigation = this.ctx.get('settingsNavigation')
    if (navigation) return navigation.open({ section: 'models' })
    // RC and alpha.1 publish the settings shell's singleton store on this slot.
    // RC 和 alpha.1 将已有设置窗口的单例状态暴露在该插槽上。
    const shell = this.ctx.slots.entries('sidebar.settings')[0]?.store
    shell?.create().actions.openSection('models')
  }
}
