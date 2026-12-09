// Codebuff (the open framework behind Freebuff) as a Metscode model, through the official
// @codebuff/sdk. Needs your own key: CODEBUFF_API_KEY (codebuff.com/api-keys).
import { AgentModel, providerOf, setupError } from "./agent-model.ts"

export interface CodebuffSettings {
  apiKey?: string
  /** Agent id from the Codebuff store. Default "codebuff/base". */
  agent?: string
  cwd?: string
  maxAgentSteps?: number
}

export function createCodebuff(settings: CodebuffSettings = {}) {
  return providerOf("codebuff", (modelId) =>
    new AgentModel("codebuff", modelId, async ({ prompt, sink }) => {
      const apiKey = settings.apiKey ?? process.env.CODEBUFF_API_KEY
      if (!apiKey) throw setupError("Codebuff needs CODEBUFF_API_KEY (get one at https://www.codebuff.com/api-keys).")
      const { CodebuffClient } = (await import("@codebuff/sdk")) as any
      const client = new CodebuffClient({ apiKey, cwd: settings.cwd ?? process.cwd() })
      const agent = modelId && modelId !== "default" ? modelId : (settings.agent ?? "codebuff/base")
      const result = await client.run({
        agent,
        prompt,
        maxAgentSteps: settings.maxAgentSteps,
        handleStreamChunk: (chunk: any) => {
          if (typeof chunk === "string") sink.text(chunk)
          else if (chunk?.type === "reasoning_chunk") sink.reasoning(chunk.chunk)
        },
      })
      if (result?.output?.type === "error") throw new Error(`Codebuff: ${result.output.message}`)
    }),
  )
}
