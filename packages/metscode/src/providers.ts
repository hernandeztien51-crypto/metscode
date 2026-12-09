// In-process registry of Metscode's own provider factories. Config refers to them as
// "metscode:<name>", so the same config works from source and from the single compiled binary
// (where there are no source files on disk to import).
import { createCliAgent } from "./cli-agent.ts"
import { createCodebuff } from "./codebuff.ts"
import { createMetsPool } from "./pool.ts"
import { createQoder } from "./qoder.ts"

export const METSCODE_PROVIDERS: Record<string, (options: any) => any> = {
  "metscode:pool": createMetsPool,
  "metscode:cli-agent": createCliAgent,
  "metscode:qoder": createQoder,
  "metscode:codebuff": createCodebuff,
}

export function registerProviders() {
  ;(globalThis as any).__metscodeProviders = METSCODE_PROVIDERS
}
