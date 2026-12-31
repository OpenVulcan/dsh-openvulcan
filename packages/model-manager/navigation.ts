import type { Remote } from '../harness/settings.ts'
import type { Directory } from '../harness/directory.ts'
import type { AccountDirectory } from '../accounts/contracts.ts'
import { UsageStore } from './usage-store.ts'
import { WebDirectory } from './web-directory.ts'
import { MediaDirectory } from './media-directory.ts'
import { ModelListing } from './listing.ts'

interface Navigation {
  get(name: 'settingsNavigation'): { open(target: { section: string }): void } | undefined
}

export class ModelWorkspace {
  readonly selectedAccounts = new Map<string, string>()
  readonly usage = new UsageStore()
  readonly listing = new ModelListing()
  readonly media = new MediaDirectory()
  readonly web = new WebDirectory()
  preview?: () => { directory: Directory | null; info?: AccountDirectory }
  recoverPicker?: (value: AccountDirectory, generation: number) => void
  target?: { service: string; selection: Directory['default'] }
  last?: { brand: string; service: string; account: string }

  constructor(private readonly ctx: Navigation, readonly remote: Remote) {}

  open(service: string | undefined, selection: Directory['default'] | null) {
    const navigation = this.ctx.get('settingsNavigation')
    if (!navigation) return
    this.target = service && selection ? { service, selection } : undefined
    navigation.open({ section: 'models' })
  }
}
