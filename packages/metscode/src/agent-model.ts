// Shared helper: turn an external coding agent (a CLI or SDK that does its own tool calls)
// into an AI SDK v3 language model so Metscode can pick it like any other model.
import { APICallError } from "@ai-sdk/provider"
import type { LanguageModelV3, LanguageModelV3CallOptions, LanguageModelV3StreamPart } from "@ai-sdk/provider"

/** A setup problem (missing key or CLI): reported once, never retried. */
export function setupError(message: string, url = "metscode://setup") {
  return new APICallError({ message, url, requestBodyValues: {}, statusCode: 401, responseBody: JSON.stringify({ error: { message } }), isRetryable: false })
}

export interface AgentSink {
  text(delta: string): void
  reasoning(delta: string): void
  usage(input: number, output: number): void
}

export type AgentRun = (input: {
  prompt: string
  effort?: string
  options: LanguageModelV3CallOptions
  sink: AgentSink
  signal?: AbortSignal
}) => Promise<void>

/** Flatten the conversation into one prompt; the agent keeps its own tool state. */
export function flatten(options: LanguageModelV3CallOptions): string {
  const lines: string[] = []
  for (const message of options.prompt) {
    if (message.role === "system") {
      continue // the external agent brings its own system prompt
    }
    const parts = Array.isArray(message.content) ? message.content : []
    const text = parts
      .map((part: any) => (part.type === "text" ? part.text : part.type === "tool-result" ? `[tool result] ${JSON.stringify(part.output).slice(0, 2000)}` : ""))
      .filter(Boolean)
      .join("\n")
    if (text) lines.push(`${message.role === "user" ? "User" : message.role === "assistant" ? "Assistant" : "Tool"}: ${text}`)
  }
  if (lines.length === 1) return lines[0].replace(/^User: /, "")
  return `Conversation so far:\n${lines.join("\n\n")}\n\nReply to the last User message.`
}

export function effortOf(options: LanguageModelV3CallOptions): string | undefined {
  for (const value of Object.values(options.providerOptions ?? {}) as Record<string, unknown>[]) {
    const effort = value?.reasoningEffort ?? value?.effort
    if (typeof effort === "string") return effort
  }
  return undefined
}

export class AgentModel implements LanguageModelV3 {
  readonly specificationVersion = "v3" as const
  readonly supportedUrls = {}
  constructor(
    readonly provider: string,
    readonly modelId: string,
    private readonly run: AgentRun,
  ) {}

  async doStream(options: LanguageModelV3CallOptions) {
    const run = this.run
    let usage = { input: 0, output: 0 }
    const stream = new ReadableStream<LanguageModelV3StreamPart>({
      async start(controller) {
        let textOpen = false
        let reasoningOpen = false
        controller.enqueue({ type: "stream-start", warnings: [] })
        const sink: AgentSink = {
          text(delta) {
            if (!delta) return
            if (reasoningOpen) {
              controller.enqueue({ type: "reasoning-end", id: "r0" })
              reasoningOpen = false
            }
            if (!textOpen) controller.enqueue({ type: "text-start", id: "t0" })
            textOpen = true
            controller.enqueue({ type: "text-delta", id: "t0", delta })
          },
          reasoning(delta) {
            if (!delta) return
            if (!reasoningOpen) controller.enqueue({ type: "reasoning-start", id: "r0" })
            reasoningOpen = true
            controller.enqueue({ type: "reasoning-delta", id: "r0", delta })
          },
          usage(input, output) {
            usage = { input, output }
          },
        }
        try {
          await run({ prompt: flatten(options), effort: effortOf(options), options, sink, signal: options.abortSignal })
          if (reasoningOpen) controller.enqueue({ type: "reasoning-end", id: "r0" })
          if (textOpen) controller.enqueue({ type: "text-end", id: "t0" })
          controller.enqueue({
            type: "finish",
            finishReason: { unified: "stop", raw: "stop" },
            usage: {
              inputTokens: { total: usage.input, noCache: usage.input, cacheRead: 0, cacheWrite: 0 },
              outputTokens: { total: usage.output, text: usage.output, reasoning: 0 },
            },
          } as any)
          controller.close()
        } catch (error) {
          controller.enqueue({ type: "error", error })
          controller.close()
        }
      },
    })
    return { stream }
  }

  async doGenerate(options: LanguageModelV3CallOptions) {
    const { stream } = await this.doStream(options)
    let text = ""
    const reader = stream.getReader()
    for (;;) {
      const next = await reader.read()
      if (next.done) break
      if (next.value.type === "text-delta") text += next.value.delta
      if (next.value.type === "error") throw next.value.error
    }
    return {
      content: [{ type: "text" as const, text }],
      finishReason: { unified: "stop", raw: "stop" },
      usage: {
        inputTokens: { total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0 },
        outputTokens: { total: 0, text: 0, reasoning: 0 },
      },
      warnings: [],
    } as any
  }
}

export function providerOf(name: string, make: (modelId: string) => LanguageModelV3) {
  const provider = (modelId: string) => make(modelId)
  provider.languageModel = make
  provider.chat = make
  provider.specificationVersion = "v3"
  provider.textEmbeddingModel = () => {
    throw new Error(`${name} has no embedding models`)
  }
  provider.imageModel = () => {
    throw new Error(`${name} has no image models`)
  }
  return provider
}
