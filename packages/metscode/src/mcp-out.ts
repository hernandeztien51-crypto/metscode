// "MCP out": Metscode as a stdio MCP server, so Claude Desktop, Cursor, Zed or any MCP client
// can hand a coding task to Metscode. Add to a client as: command "metscode", args ["connectors", "serve"].
import { spawn } from "node:child_process"
import path from "node:path"

import { COMPILED } from "./compiled.ts"
// The single binary calls itself; from source, the bash launcher.
const LAUNCHER = COMPILED ? process.execPath : path.resolve(import.meta.dir, "../bin/metscode")
const PROTOCOL = "2025-06-18"

const tools = [
  {
    name: "metscode_run",
    description: "Run a coding task with Metscode in a folder and return its answer. Metscode edits files with its own tools.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "What to do" },
        directory: { type: "string", description: "Project folder (default: where the server was started)" },
        model: { type: "string", description: "provider/model#effort, e.g. deepseek-4.1/deepseek-v4.1-flash#high" },
      },
      required: ["prompt"],
    },
  },
]

function runMetscode(input: { prompt: string; directory?: string; model?: string }) {
  return new Promise<string>((resolve) => {
    const args = ["run", ...(input.model ? ["-m", input.model] : []), input.prompt]
    const child = spawn(LAUNCHER, args, { cwd: input.directory ?? process.cwd(), stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, NO_COLOR: "1" } })
    let out = ""
    child.stdout.on("data", (d) => (out += d))
    child.stderr.on("data", (d) => (out += d))
    child.on("close", () => resolve(out.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").trim() || "(no output)"))
    child.on("error", (e) => resolve(`metscode failed to start: ${e.message}`))
  })
}

export async function handle(msg: any): Promise<any | undefined> {
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id: msg.id, result })
  switch (msg.method) {
    case "initialize":
      return reply({ protocolVersion: msg.params?.protocolVersion ?? PROTOCOL, capabilities: { tools: {} }, serverInfo: { name: "metscode", version: "0.1.0" } })
    case "notifications/initialized":
      return undefined
    case "ping":
      return reply({})
    case "tools/list":
      return reply({ tools })
    case "tools/call": {
      if (msg.params?.name !== "metscode_run") return { jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: "unknown tool" } }
      const text = await runMetscode(msg.params.arguments ?? {})
      return reply({ content: [{ type: "text", text }] })
    }
    default:
      return msg.id === undefined ? undefined : { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "method not found" } }
  }
}

export async function serve() {
  let buffer = ""
  process.stdin.setEncoding("utf8")
  for await (const chunk of process.stdin) {
    buffer += chunk
    let i: number
    while ((i = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, i).trim()
      buffer = buffer.slice(i + 1)
      if (!line) continue
      try {
        const out = await handle(JSON.parse(line))
        if (out) process.stdout.write(JSON.stringify(out) + "\n")
      } catch (error) {
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: String(error) } }) + "\n")
      }
    }
  }
}
