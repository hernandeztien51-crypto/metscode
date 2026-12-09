// Qoder as a Metscode model: runs the official Qoder CLI in headless mode
// (`qoder -p --output-format stream-json`), documented at docs.qoder.com/cli/headless.
// Auth is Qoder's own: an interactive `qoder` sign-in, or QODER_PERSONAL_ACCESS_TOKEN.
import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { AgentModel, providerOf, setupError } from "./agent-model.ts"

export interface QoderSettings {
  /** CLI to run. Default: "qoder" (falls back to "qodercli"). */
  command?: string
  /** Extra args, e.g. ["--permission-mode", "accept_edits"]. */
  args?: string[]
  /** Working directory. Default: process.cwd(). */
  cwd?: string
  /** Permission mode passed to Qoder. Default "default" (Qoder denies risky tools in headless mode). */
  permissionMode?: "default" | "accept_edits" | "bypass_permissions" | "dont_ask" | "auto"
  maxTurns?: number
}

function which(command: string) {
  const paths = (process.env.PATH ?? "").split(":")
  return paths.some((dir) => dir && existsSync(`${dir}/${command}`))
}

export function createQoder(settings: QoderSettings = {}) {
  const command = settings.command ?? (which("qoder") ? "qoder" : "qodercli")
  return providerOf("qoder", (modelId) =>
    new AgentModel("qoder", modelId, ({ prompt, effort, sink, signal }) =>
      new Promise<void>((resolve, reject) => {
        const args = ["-p", "--output-format", "stream-json"]
        if (modelId && modelId !== "default" && modelId !== "auto") args.push("--model", modelId)
        if (effort && effort !== "default") args.push("--reasoning-effort", effort)
        if (settings.permissionMode) args.push("--permission-mode", settings.permissionMode)
        if (settings.maxTurns) args.push("--max-turns", String(settings.maxTurns))
        args.push(...(settings.args ?? []))
        const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], signal, env: process.env, cwd: settings.cwd ?? process.cwd() })
        let buffer = ""
        let stderr = ""
        let sawResult = false
        let streamed = false
        child.on("error", (error: any) =>
          reject(
            error?.code === "ENOENT"
              ? setupError(`Qoder CLI not found ("${command}"). Install it: curl -fsSL https://qoder.com/install | bash  (or npm i -g @qoder-ai/qodercli), then run "qoder" once to sign in.`)
              : error,
          ),
        )
        child.stderr.on("data", (chunk) => (stderr += chunk))
        child.stdout.on("data", (chunk) => {
          buffer += chunk
          let index: number
          while ((index = buffer.indexOf("\n")) >= 0) {
            const line = buffer.slice(0, index).trim()
            buffer = buffer.slice(index + 1)
            if (!line) continue
            let event: any
            try {
              event = JSON.parse(line)
            } catch {
              continue
            }
            if (event.type === "stream_event" && event.event?.type === "content_block_delta") {
              const delta = event.event.delta
              if (delta?.type === "text_delta") (sink.text(delta.text), (streamed = true))
              if (delta?.type === "thinking_delta") sink.reasoning(delta.thinking)
            }
            if (event.type === "assistant" && !streamed && !event.parent_tool_use_id) {
              for (const block of event.message?.content ?? []) {
                if (block.type === "text") sink.text(block.text)
                if (block.type === "thinking") sink.reasoning(block.thinking ?? "")
                if (block.type === "tool_use") sink.reasoning(`\n[qoder ran ${block.name}]\n`)
              }
            }
            if (event.type === "result") {
              sawResult = true
              const usage = event.usage ?? {}
              sink.usage(usage.input_tokens ?? 0, usage.output_tokens ?? 0)
              if (event.is_error) reject(new Error(`Qoder: ${event.error_message ?? event.result ?? event.subtype}`))
            }
          }
        })
        child.on("close", (code) => {
          if (sawResult) return resolve()
          if (code === 0) return resolve()
          reject(new Error(`Qoder CLI exited with code ${code}: ${stderr.trim().slice(-800)}`))
        })
        child.stdin.end(prompt)
      }),
    ),
  )
}
