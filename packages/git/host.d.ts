declare module 'openvulcan:git-host' {
  type Ctx = import('@deepseek-ai/cordis').Context
  type Session = import('@deepseek-ai/dsh-session').Session
  type Git = import('./repository.ts').Git
  export const WorktreeService: unknown
  export const ForgePanelController: unknown
  export function ownerView(ctx: Ctx): boolean
  export function gitIn(ctx: Ctx, config: object, session: Session, cwd: string, signal: AbortSignal): Git
  export function gitUnconfined(ctx: Ctx, config: object, cwd: string, signal: AbortSignal): Git
  type Created = { path: string; baseCommit: string; from: string | null }
  export function createdWorktree(ctx: Ctx, session: Session): Created | null
  export function forkPoint(
    git: Git,
    inspection: { checkout: { root: string }; upstream: string | null; remotes: { name: string; urls: string[] }[] },
    created: Created | null,
  ): Promise<{ commit: string; label: string } | null>
  export function diffFilterOverrides(git: Git): Promise<Record<string, string>>
  export const DIFF: readonly string[]
  export function parseNumstat(output: string): import('./summary.ts').LineCount[]
  export function decodeText(data: Uint8Array): string | undefined
  export function parseRemotes(output: string): { name: string; urls: string[] }[]
  export class SessionPanel {
    constructor(
      ctx: Ctx,
      config: object,
      session: Session,
      revision: (ref: unknown) => number,
      kept: unknown,
      idle: () => void,
    )
    keep(): unknown
    reinspect(): void
    refresh(): Promise<void>
    dispose(): Promise<void>
  }
}
