import type {Context} from '@deepseek-ai/cordis'
type Runtime = { readonly memoryInstalled:boolean; memory(child: Context): void; bots(child: Context): void }
declare module '@deepseek-ai/cordis' {
  interface Context { openvulcanAssistantRuntime: Runtime }
}
export function createRuntime(ctx: Context): Runtime
