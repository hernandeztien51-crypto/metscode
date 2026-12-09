// Ask a model (or agent) through Metscode itself, as a one-shot `run`, and collect its answer.
// Used by team mode and the web page, so they get every provider, pool, agent and route for free.
import { spawn } from "node:child_process"
import { selfCommand } from "./compiled.ts"

export interface AskOptions {
  model: string
  session?: string
  cwd?: string
  /** "plan" only reads; "build" may edit files and run commands. */
  agent?: "plan" | "build" | string
  title?: string
  onText?: (text: string) => void
  signal?: AbortSignal
}

export interface Answer {
  text: string
  session?: string
  tokens: { input: number; output: number }
  cost: number
  ms: number
  error?: string
}

export function ask(prompt: string, o: AskOptions): Promise<Answer> {
  const [cmd, ...pre] = selfCommand()
  const args = [...pre, "run", "--format", "json", "-m", o.model, ...(o.agent ? ["--agent", o.agent] : []), ...(o.session ? ["--session", o.session] : []), ...(o.title ? ["--title", o.title] : []), prompt]
  const started = performance.now()
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: o.cwd ?? process.cwd(), env: { ...process.env, NO_COLOR: "1" }, stdio: ["ignore", "pipe", "pipe"], signal: o.signal })
    let buffer = ""
    let stderr = ""
    const out: Answer = { text: "", tokens: { input: 0, output: 0 }, cost: 0, ms: 0 }
    child.stdout.on("data", (chunk) => {
      buffer += chunk
      let nl: number
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl)
        buffer = buffer.slice(nl + 1)
        try {
          const event = JSON.parse(line)
          out.session ??= event.sessionID
          if (event.type === "text" && event.part?.text) {
            out.text += (out.text ? "\n" : "") + event.part.text
            o.onText?.(event.part.text)
          }
          if (event.type === "step_finish") {
            out.tokens.input += event.part?.tokens?.input ?? 0
            out.tokens.output += event.part?.tokens?.output ?? 0
            out.cost += event.part?.cost ?? 0
          }
          if (event.type === "error") out.error = event.error?.data?.message ?? event.error?.message ?? JSON.stringify(event.error)
        } catch {}
      }
    })
    child.stderr.on("data", (chunk) => (stderr += chunk))
    child.on("error", (e) => resolve({ ...out, error: String(e), ms: performance.now() - started }))
    child.on("close", (code) => {
      out.ms = performance.now() - started
      if (code !== 0 && !out.text) out.error ??= stderr.replace(/\x1b\[[0-9;]*m/g, "").trim().split("\n").slice(-3).join(" ") || `exit ${code}`
      resolve(out)
    })
  })
}
