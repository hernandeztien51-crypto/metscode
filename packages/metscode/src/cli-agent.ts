// Other opencode-family agents as Metscode models. Each one runs its own documented
// headless mode with the user's own install, sign-in and keys:
//   opencode run --format json      (sst/opencode)
//   kilo run --format json          (Kilo Code CLI, an opencode fork)
//   crush run --quiet               (Charm Crush, the original OpenCode)
// Metscode only sees the agent's answer; the agent does its own tool calls.
import { spawn } from "node:child_process"
import { AgentModel, providerOf, setupError } from "./agent-model.ts"

export type CliPreset = "opencode" | "kilo" | "crush" | "custom"

export interface CliAgentSettings {
  preset?: CliPreset
  /** Binary to run. Defaults to the preset's name. */
  command?: string
  /** Extra args, e.g. ["--auto"] for kilo/opencode or ["-y"] for crush. */
  args?: string[]
  cwd?: string
  env?: Record<string, string>
}

const INSTALL: Record<string, string> = {
  opencode: "npm i -g opencode-ai",
  kilo: "npm i -g @kilocode/cli",
  crush: "npm i -g @charmland/crush",
}

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g

export function buildArgs(preset: CliPreset, modelId: string, effort: string | undefined, prompt: string, extra: string[] = []) {
  const model = modelId && modelId !== "default" ? modelId : undefined
  if (preset === "crush") {
    const args = ["run", "--quiet"]
    if (model) args.push("--model", model)
    if (effort && effort !== "default") args.push("--reasoning-effort", effort)
    return [...args, ...extra, prompt]
  }
  if (preset === "custom") return [...extra, prompt]
  const args = ["run", "--format", "json"]
  if (model) args.push("--model", model)
  if (effort && effort !== "default") args.push("--variant", effort)
  return [...args, ...extra, prompt]
}

export function createCliAgent(settings: CliAgentSettings = {}) {
  const preset = settings.preset ?? "opencode"
  const command = settings.command ?? preset
  const name = `metscode-${preset}`
  return providerOf(name, (modelId) =>
    new AgentModel(name, modelId, ({ prompt, effort, sink, signal }) =>
      new Promise<void>((resolve, reject) => {
        const args = buildArgs(preset, modelId, effort, prompt, settings.args)
        const child = spawn(command, args, {
          cwd: settings.cwd ?? process.cwd(),
          stdio: ["ignore", "pipe", "pipe"],
          signal,
          // Keep the child out of Metscode's own routing preload and config dir.
          env: { ...process.env, BUN_OPTIONS: "", ...settings.env },
        })
        const json = preset === "opencode" || preset === "kilo"
        let buffer = ""
        let stderr = ""
        let wrote = false
        child.on("error", (error: any) =>
          reject(error?.code === "ENOENT" ? setupError(`${command} not found. Install it: ${INSTALL[preset] ?? command}, sign in or set its keys, then pick it again.`) : error),
        )
        child.stderr.on("data", (chunk) => (stderr += chunk))
        child.stdout.on("data", (chunk) => {
          if (!json) {
            const text = String(chunk).replace(ANSI, "")
            if (text) {
              wrote = true
              sink.text(text)
            }
            return
          }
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
            const part = event.part ?? {}
            if (event.type === "text" && part.text) {
              wrote = true
              sink.text(part.text)
            } else if (event.type === "reasoning" && part.text) sink.reasoning(part.text)
            else if (event.type === "tool_use" && part.tool) sink.reasoning(`[${preset} ran ${part.tool}]\n`)
            else if (event.type === "step_finish" && part.tokens) sink.usage(part.tokens.input ?? 0, part.tokens.output ?? 0)
            else if (event.type === "error") stderr += JSON.stringify(event.error ?? event) + "\n"
          }
        })
        child.on("close", (code) => {
          if (code === 0 || wrote) return resolve()
          reject(setupError(`${command} exited with code ${code}: ${stderr.replace(ANSI, "").trim().slice(-800) || "no output"}`))
        })
      }),
    ),
  )
}

export const createOpencodeAgent = (s: CliAgentSettings = {}) => createCliAgent({ ...s, preset: "opencode" })
export const createKiloAgent = (s: CliAgentSettings = {}) => createCliAgent({ ...s, preset: "kilo" })
export const createCrushAgent = (s: CliAgentSettings = {}) => createCliAgent({ ...s, preset: "crush" })
