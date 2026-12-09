// The `metscode` launcher: Metscode's own commands, then everything else goes to the
// opencode CLI underneath (with the Metscode routing preload when a route is on).
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { AGENTS, AUTO_CHAIN, autoPools, BUILTIN, DEEPSEEK_POOL, effortVariants, HOSTS, POOL_HOSTS, POOLS } from "./catalog.ts"
import { CONNECTORS } from "./connectors.ts"
import { rewrite, type RouteSettings } from "./route.ts"
import { makeTheme, paletteFromImage, PRESETS } from "./theme.ts"
import { COMPILED } from "./compiled.ts"
import { loadKeys } from "./accounts.ts"
import { accountsCmd, freeCmd, modelsCmd, studioCmd, teamCmd, usageCmd } from "./commands.ts"

loadKeys()
import workerSource from "../worker/worker.js" with { type: "text" }
import wranglerSource from "../worker/wrangler.toml" with { type: "text" }

const ROOT = path.resolve(import.meta.dir, "../../..")
const PKG = path.join(ROOT, "packages/metscode")
const SRC = path.join(PKG, "src")
const CLI_ENTRY = path.join(ROOT, "packages/cli/src/index.ts")
const CONFIG_DIR =
  process.env.OPENCODE_CONFIG_DIR ?? path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "metscode")
const CONFIG_FILE = path.join(CONFIG_DIR, "metscode.json")
const CLI_FILE = path.join(CONFIG_DIR, "cli.json")
const ROUTE_FILE = path.join(CONFIG_DIR, "route.json")
const PROJECTS_FILE = path.join(CONFIG_DIR, "projects.json")
const THEMES_DIR = path.join(CONFIG_DIR, "themes")
const AUTO_POOLS_FILE = path.join(CONFIG_DIR, "auto-pools.json")

const c = {
  b: (s: string) => `\x1b[1m${s}\x1b[0m`,
  dim: (s: string) => `\x1b[2m${s}\x1b[0m`,
  ok: (s: string) => `\x1b[32m${s}\x1b[0m`,
  warn: (s: string) => `\x1b[33m${s}\x1b[0m`,
  p: (s: string) => `\x1b[38;5;141m${s}\x1b[0m`,
}

function readJSON<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(file, "utf8").replace(/^\s*\/\/.*$/gm, "")) as T
  } catch {
    return fallback
  }
}
function writeJSON(file: string, value: unknown) {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(value, null, 2) + "\n")
}
const hasKey = (env: string[]) => env.some((name) => Boolean(process.env[name]))
const onPath = (cmd: string) => (process.env.PATH ?? "").split(path.delimiter).some((d) => d && existsSync(path.join(d, cmd)))
const flag = (args: string[], name: string) => {
  const i = args.indexOf(`--${name}`)
  if (i < 0) return undefined
  const v = args[i + 1]
  args.splice(i, v && !v.startsWith("--") ? 2 : 1)
  return v && !v.startsWith("--") ? v : "true"
}
const fileURL = (file: string) => `aisdk:metscode:${file.replace(/\.ts$/, "")}`

// ---------- setup ----------

async function probe(url: string, key?: string) {
  try {
    const res = await fetch(url, { headers: key ? { authorization: `Bearer ${key}` } : {}, signal: AbortSignal.timeout(1500) })
    if (!res.ok) return undefined
    const body: any = await res.json()
    const list = Array.isArray(body?.data) ? body.data : Array.isArray(body) ? body : []
    return list.map((m: any) => String(m.id ?? m.name)).filter(Boolean) as string[]
  } catch {
    return undefined
  }
}

const reasoning = (effort: string[]) => ({ reasoning: { supported: true as const, effort } })

function modelsOf(ids: string[], effort = true) {
  return Object.fromEntries(
    ids.map((id) => [id, { name: id, ...(effort ? { capabilities: reasoning(["low", "medium", "high"]), variants: effortVariants(["low", "medium", "high"]) } : {}) }]),
  )
}

type PoolDefs = Record<string, { name: string; reasoning: boolean; hosts: Record<string, string> }>

/** Starter pools plus whatever `providers refresh` found on your hosts. */
export function poolDefs(): PoolDefs {
  const defs: PoolDefs = structuredClone(POOLS)
  const auto = readJSON<Record<string, Record<string, string>>>(AUTO_POOLS_FILE, {})
  for (const [key, hosts] of Object.entries(auto)) {
    const existing = Object.entries(defs).find(([id, d]) => id === key || Object.entries(hosts).some(([h, m]) => d.hosts[h] === m))
    if (existing) existing[1].hosts = { ...existing[1].hosts, ...hosts }
    else defs[key] = { name: key, reasoning: /r1|reason|think|gpt-oss|qwq|v3\.1|v3\.2|v4|glm-4\.[5-9]|m2/.test(key), hosts }
  }
  return defs
}

function poolHosts(hosts: Record<string, string>, order: string[] = []) {
  return Object.entries(hosts)
    .filter(([id]) => POOL_HOSTS[id.split("#")[0]])
    .sort(([a], [b]) => (order.indexOf(a.split("#")[0]) + 1 || 99) - (order.indexOf(b.split("#")[0]) + 1 || 99))
    .map(([id, model]) => {
      // "zen#hy4" is the zen host serving a second model in the same pool.
      const h = POOL_HOSTS[id.split("#")[0]]
      return { id, name: h.name, baseURL: h.baseURL, model, apiKeyEnv: h.env, effortStyle: h.effort, ...(h.publicKey ? { publicKey: h.publicKey } : {}), ...(h.anonymous ? { anonymous: true } : {}), ...(h.env.length ? {} : { keyless: true, apiKey: "local" }) }
    })
}

export function buildPool(order: string[] = []) {
  const defs = poolDefs()
  return {
    name: "Pooled (every host that serves it)",
    package: fileURL("pool.ts"),
    settings: {
      name: "pool",
      strategy: "failover",
      order,
      models: Object.fromEntries(Object.entries(defs).map(([id, d]) => [id, poolHosts(d.hosts, order)])),
      // When every host of a model is out (rate-limited until its reset), fall through instead of stopping.
      fallback: {
        auto: AUTO_CHAIN,
        ...Object.fromEntries(Object.keys(defs).filter((id) => id !== "auto" && id !== "free-mix").map((id) => [id, ["free-mix"]])),
      },
    },
    models: Object.fromEntries(
      Object.entries(defs).map(([id, d]) => [
        id,
        { name: id === "auto" ? d.name : `${d.name} · ${Object.keys(d.hosts).length} hosts`, ...(d.reasoning ? { capabilities: reasoning(["none", "low", "medium", "high"]), variants: effortVariants(["off", "low", "medium", "high"]) } : {}) },
      ]),
    ),
  }
}

export async function buildProviders(all = false, order: string[] = []) {
  const providers: Record<string, any> = {}
  // Every model that two or more hosts serve, as one entry with failover.
  providers.pool = buildPool(order)
  // One DeepSeek V4.1 Flash, many hosts, failover in order.
  providers["deepseek-4.1"] = {
    name: "DeepSeek 4.1 (all hosts)",
    package: fileURL("pool.ts"),
    settings: {
      name: "deepseek-4.1",
      strategy: "failover",
      hosts: DEEPSEEK_POOL.map((h) => ({ id: h.id, name: h.name, baseURL: h.baseURL, model: h.model, apiKeyEnv: h.env, effortStyle: h.effort })),
    },
    models: {
      "deepseek-v4.1-flash": {
        name: "DeepSeek V4.1 Flash",
        capabilities: reasoning(["none", "low", "medium", "high", "max"]),
        variants: effortVariants(),
      },
    },
  }
  for (const host of HOSTS) {
    const local = host.group === "local"
    const key = host.env.map((e) => process.env[e]).find(Boolean)
    const keyless = host.group === "no-login"
    if (!all && !local && !keyless && !key) continue
    let models = host.models
    if (local) {
      const live = await probe(`${host.baseURL}/models`)
      if (!live && !all) continue
      if (live?.length) models = live
    }
    providers[host.id] = {
      name: host.name,
      package: "@ai-sdk/openai-compatible",
      ...(host.env.length ? { env: host.env } : {}),
      settings: { baseURL: host.baseURL, ...(local ? { apiKey: "local" } : keyless ? { apiKey: "none" } : {}) },
      models: modelsOf(models, host.effort !== undefined && host.effort !== "none"),
    }
  }
  for (const agent of AGENTS) {
    providers[agent.id] = {
      name: agent.name,
      package: fileURL(agent.file),
      settings: agent.settings,
      models: {
        default: { name: `${agent.name} (its default model)`, capabilities: reasoning(["low", "medium", "high"]), variants: effortVariants(["low", "medium", "high"]) },
        ...(agent.id === "codebuff" ? { "codebuff/base": { name: "Codebuff base agent" } } : {}),
      },
    }
  }
  return providers
}

async function setup(args: string[]) {
  const all = flag(args, "all") !== undefined
  const config = readJSON<Record<string, any>>(CONFIG_FILE, {})
  const generated = await buildProviders(all, config.providers?.pool?.settings?.order ?? [])
  const marker = path.join(CONFIG_DIR, ".metscode-generated.json")
  const previous = readJSON<string[]>(marker, [])
  const keep = Object.fromEntries(Object.entries(config.providers ?? {}).filter(([id]) => !previous.includes(id) && !(id in generated)))
  writeJSON(marker, Object.keys(generated))
  config.$schema ??= "https://opencode.ai/config.json"
  config.providers = { ...generated, ...keep }
  writeJSON(CONFIG_FILE, config)
  const cli = readJSON<Record<string, any>>(CLI_FILE, {})
  cli.theme ??= { name: "metscode" }
  writeJSON(CLI_FILE, cli)
  const keys = DEEPSEEK_POOL.filter((h) => hasKey(h.env)).length
  console.log(`${c.ok("✓")} Wrote ${CONFIG_FILE}`)
  console.log(`  ${Object.keys(generated.pool.models).length} pooled models (DeepSeek, Qwen, Kimi, GLM, gpt-oss, Llama, Mistral, MiniMax), DeepSeek 4.1 has keys for ${keys} of ${DEEPSEEK_POOL.length} hosts.`)
  console.log(c.dim(`  Run ${c.b("metscode providers refresh")} with your keys to pool every other model your hosts share.`))
  if (!keys) console.log(c.dim(`  No DeepSeek keys yet: set e.g. DEEPSEEK_API_KEY or OPENROUTER_API_KEY, then run ${c.b("metscode setup")} again.`))
  console.log(c.dim(`  No login needed: OpenCode Zen's free models, Pollinations (third-party: prompts go to them), Ollama, LM Studio and llama.cpp. See metscode free; connect more with metscode accounts.`))
}

// ---------- providers / pool ----------

function providersCmd(args: string[]) {
  const sub = args[0] ?? "list"
  if (sub === "refresh") return refresh()
  const row = (ok: boolean, name: string, extra = "") => console.log(`  ${ok ? c.ok("●") : c.dim("○")} ${name}${extra ? c.dim("  " + extra) : ""}`)
  console.log(c.b("\nBuilt in (set the key):"))
  for (const p of BUILTIN) row(hasKey(p.env) || p.env.length === 0, `${p.name}`, [p.env.join(" or "), p.note].filter(Boolean).join(" · "))
  for (const group of ["local", "router", "cloud"] as const) {
    console.log(c.b(`\n${group === "local" ? "Local, no key" : group === "router" ? "Routers" : "More cloud hosts"}:`))
    for (const h of HOSTS.filter((h) => h.group === group)) row(group === "local" || hasKey(h.env), h.name, [h.env.join(" or "), h.verified ? "" : "url unverified"].filter(Boolean).join(" · "))
  }
  console.log(c.b("\nAgents you can pick like models:"))
  for (const a of AGENTS) row(a.id === "codebuff" ? hasKey(["CODEBUFF_API_KEY"]) : onPath(a.id === "qoder" ? "qodercli" : a.settings.preset!), a.name, a.install)
  console.log(c.dim(`\n${BUILTIN.length + HOSTS.length + DEEPSEEK_POOL.length + AGENTS.length} entries. ● ready  ○ needs a key, install or server.`))
}

async function refresh() {
  const config = readJSON<Record<string, any>>(CONFIG_FILE, {})
  let changed = 0
  for (const [id, p] of Object.entries<any>(config.providers ?? {})) {
    if (p.package !== "@ai-sdk/openai-compatible" || !p.settings?.baseURL) continue
    const key = p.settings.apiKey && p.settings.apiKey !== "local" ? p.settings.apiKey : (p.env ?? []).map((e: string) => process.env[e]).find(Boolean)
    const live = await probe(`${p.settings.baseURL.replace(/\/$/, "")}/models`, key)
    if (!live?.length) {
      console.log(`  ${c.dim("○")} ${id}: no model list (${key ? "host didn't answer" : "no key"})`)
      continue
    }
    const host = HOSTS.find((h) => h.id === id)
    p.models = { ...modelsOf(live.slice(0, 200), host?.effort !== undefined && host.effort !== "none"), ...Object.fromEntries(Object.entries(p.models ?? {}).filter(([m]) => live.includes(m))) }
    changed++
    console.log(`  ${c.ok("●")} ${id}: ${live.length} models`)
  }
  // Find every model that more than one of your hosts serves and pool it.
  const live: Record<string, string[]> = {}
  for (const [id, h] of Object.entries(POOL_HOSTS)) {
    const key = h.env.map((e) => process.env[e]).find(Boolean)
    if (h.env.length && !key) continue
    const ids = await probe(`${h.baseURL.replace(/\/$/, "")}/models`, key)
    if (ids?.length) live[id] = ids
  }
  const found = autoPools(live)
  writeJSON(AUTO_POOLS_FILE, found)
  config.providers ??= {}
  config.providers.pool = buildPool(config.providers.pool?.settings?.order ?? [])
  writeJSON(CONFIG_FILE, config)
  console.log(`  ${c.ok("●")} pool: asked ${Object.keys(live).length} hosts, ${Object.keys(found).length} models are served by 2 or more of them`)
}

function poolCmd(args: string[]) {
  const config = readJSON<Record<string, any>>(CONFIG_FILE, {})
  const pool = config.providers?.pool
  if (!pool) return console.log(`Run ${c.b("metscode setup")} first.`)
  const order: string[] = pool.settings.order ?? []
  if (args[0] === "order" && args[1]) {
    config.providers.pool = buildPool(args[1].split(","))
    if (config.providers["deepseek-4.1"]) {
      const o = args[1].split(",")
      config.providers["deepseek-4.1"].settings.hosts.sort((a: any, b: any) => (o.indexOf(a.id) + 1 || 99) - (o.indexOf(b.id) + 1 || 99))
    }
    writeJSON(CONFIG_FILE, config)
    return console.log(`${c.ok("✓")} Hosts now tried in this order first: ${args[1]}`)
  }
  const models: Record<string, any[]> = pool.settings.models ?? {}
  const ready = (h: any) => h.keyless || hasKey(h.apiKeyEnv ?? [])
  if (args[0] && models[args[0]]) {
    console.log(c.b(`${args[0]} (tried top to bottom, a failing host sits out 60s):`))
    models[args[0]].forEach((h, i) => console.log(`  ${i + 1}. ${ready(h) ? c.ok("●") : c.dim("○")} ${h.id.padEnd(12)} ${c.dim(h.model)}`))
    return console.log(c.dim(`\nmetscode run -m pool/${args[0]}${pool.models[args[0]]?.variants ? "#high" : ""} "…"`))
  }
  console.log(c.b("Pooled models (one entry, every host that serves it, failover in order):"))
  for (const [id, hosts] of Object.entries(models)) {
    const n = hosts.filter(ready).length
    console.log(`  ${n ? c.ok("●") : c.dim("○")} ${id.padEnd(22)} ${n}/${hosts.length} hosts ready  ${c.dim(hosts.map((h) => h.id).join(", "))}`)
  }
  console.log(c.dim(`\nmetscode pool <model> | order groq,deepinfra,… | providers refresh (finds more shared models)${order.length ? "\nOrder: " + order.join(", ") : ""}`))
}

// ---------- route ----------

function routeCmd(args: string[]) {
  const file = ROUTE_FILE
  const sub = args[0] ?? "status"
  const current = readJSON<RouteSettings>(file, { mode: "off" })
  const save = (s: RouteSettings) => {
    writeJSON(file, s)
    console.log(`${c.ok("✓")} Route: ${describe(s)}`)
  }
  if (sub === "cloudflare") {
    const token = flag(args, "token") ?? process.env.CLOUDFLARE_AI_GATEWAY_TOKEN
    const fallback = flag(args, "fallback") as any
    const [, accountId = process.env.CLOUDFLARE_ACCOUNT_ID, gateway = process.env.CLOUDFLARE_GATEWAY_ID ?? "default"] = args
    if (!accountId) return console.log("Usage: metscode route cloudflare <account-id> [gateway] [--token T] [--fallback direct|worker|proxy]")
    return save({ ...current, mode: "cloudflare", cloudflare: { accountId, gateway, ...(token ? { token } : {}), ...(fallback ? { fallback } : {}) } })
  }
  if (sub === "worker") {
    const token = flag(args, "token")
    if (!args[1]) return console.log("Usage: metscode route worker <https://your-worker.workers.dev> [--token T]")
    return save({ ...current, mode: "worker", worker: { url: args[1], ...(token ? { token } : {}) } })
  }
  if (sub === "warp") {
    const port = flag(args, "port") ?? "40000"
    return save({ ...current, mode: "proxy", proxy: { url: `http://127.0.0.1:${port}` } })
  }
  if (sub === "proxy") {
    if (!args[1]) return console.log("Usage: metscode route proxy <http://host:port>")
    return save({ ...current, mode: "proxy", proxy: { url: args[1] } })
  }
  if (sub === "off") return save({ ...current, mode: "off" })
  if (sub === "deploy-worker") {
    console.log(`Deploy the Metscode proxy Worker to your own Cloudflare account:\n
  cd ${workerDir()}
  npx wrangler login
  npx wrangler secret put METSCODE_TOKEN     # any long random string
  npx wrangler deploy
  metscode route worker https://metscode-proxy.<your-subdomain>.workers.dev --token <same string>\n`)
    return
  }
  console.log(`Route: ${describe(current)}`)
  for (const sample of ["https://api.deepseek.com/chat/completions", "https://openrouter.ai/api/v1/chat/completions", "https://api.together.xyz/v1/chat/completions", "http://127.0.0.1:11434/v1/chat/completions"]) {
    const r = rewrite(current, sample)
    console.log(`  ${c.dim(sample)}\n    → ${r ? r.url + (r.proxy ? c.dim(` via ${r.proxy}`) : "") : c.dim("direct")}`)
  }
  console.log(c.dim(`\nmetscode route cloudflare <account> [gateway] | worker <url> | warp [--port 40000] | proxy <url> | off | deploy-worker`))
}
function workerDir() {
  // Write the Worker's two files next to the config, so this works from the single binary too.
  const dir = path.join(CONFIG_DIR, "worker")
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, "worker.js"), workerSource)
  if (!existsSync(path.join(dir, "wrangler.toml"))) writeFileSync(path.join(dir, "wrangler.toml"), wranglerSource)
  return dir
}
function describe(s: RouteSettings) {
  if (s.mode === "cloudflare") return `Cloudflare AI Gateway ${s.cloudflare?.accountId}/${s.cloudflare?.gateway}${s.cloudflare?.fallback ? `, others via ${s.cloudflare.fallback}` : ""}`
  if (s.mode === "worker") return `your Cloudflare Worker ${s.worker?.url}`
  if (s.mode === "proxy") return `proxy ${s.proxy?.url}${s.proxy?.url.includes(":40000") ? " (Cloudflare WARP)" : ""}`
  return "off (direct)"
}

// ---------- themes ----------

async function themeCmd(args: string[]) {
  const sub = args[0] ?? "list"
  const cli = readJSON<Record<string, any>>(CLI_FILE, {})
  const custom = existsSync(THEMES_DIR) ? readdirSync(THEMES_DIR).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)) : []
  if (sub === "use" && args[1]) {
    cli.theme = { ...(cli.theme ?? {}), name: args[1] }
    writeJSON(CLI_FILE, cli)
    return console.log(`${c.ok("✓")} Theme set to ${args[1]}`)
  }
  if (sub === "new" || sub === "from-image") {
    const name = flag(args, "name") ?? (sub === "new" ? args[1] : path.basename(args[1] ?? "wallpaper").replace(/\.\w+$/, ""))
    const glass = flag(args, "glass") !== undefined
    let palette
    if (sub === "from-image") {
      if (!args[1] || !existsSync(args[1])) return console.log("Usage: metscode theme from-image <picture> [--name n] [--glass]")
      palette = await paletteFromImage(args[1], glass)
    } else {
      if (!name) return console.log("Usage: metscode theme new <name> --primary #hex [--bg #hex|transparent] [--text #hex] [--accent #hex]")
      palette = {
        background: glass ? "transparent" : (flag(args, "bg") ?? "#0e1016"),
        text: flag(args, "text") ?? "#e7e9f0",
        primary: flag(args, "primary") ?? "#8f73ff",
        accent: flag(args, "accent"),
        secondary: flag(args, "secondary"),
      }
    }
    writeJSON(path.join(THEMES_DIR, `${name}.json`), makeTheme(palette as any))
    cli.theme = { ...(cli.theme ?? {}), name }
    writeJSON(CLI_FILE, cli)
    console.log(`${c.ok("✓")} Made theme ${c.b(name!)} (${palette.background}, primary ${palette.primary}) and switched to it.`)
    return
  }
  console.log(c.b("Metscode themes:"), Object.keys(PRESETS).join(", "))
  console.log(c.b("Your themes:"), custom.join(", ") || c.dim("none yet"))
  console.log(c.dim("Plus every opencode theme (dracula, tokyonight, catppuccin, …). Active: " + (cli.theme?.name ?? "metscode")))
  console.log(c.dim("metscode theme use <name> | new <name> --primary #hex [--bg …|--glass] | from-image <picture> [--glass]"))
}

// ---------- connectors ----------

function connectorsCmd(args: string[]) {
  const sub = args[0] ?? "list"
  const config = readJSON<Record<string, any>>(CONFIG_FILE, {})
  config.mcp ??= {}
  config.mcp.servers ??= {}
  if (sub === "add" && args[1]) {
    const item = CONNECTORS.find((x) => x.id === args[1])
    if (!item) return console.log(`Unknown connector ${args[1]}. Try: metscode connectors list`)
    const extra = args.slice(2)
    config.mcp.servers[item.id] = item.server(extra)
    writeJSON(CONFIG_FILE, config)
    console.log(`${c.ok("✓")} Added ${item.name}.${item.auth ? c.dim(" " + item.auth) : ""}`)
    return
  }
  if (sub === "remove" && args[1]) {
    delete config.mcp.servers[args[1]]
    writeJSON(CONFIG_FILE, config)
    return console.log(`${c.ok("✓")} Removed ${args[1]}`)
  }
  if (sub === "serve") return import("./mcp-out.ts").then((m) => m.serve())
  console.log(c.b("Connectors (MCP) you can add with one command:"))
  for (const x of CONNECTORS) console.log(`  ${config.mcp.servers[x.id] ? c.ok("●") : c.dim("○")} ${x.id.padEnd(20)} ${x.name}${c.dim("  " + x.kind)}`)
  console.log(c.dim("\nmetscode connectors add <id> [args] | remove <id> | serve  (serve = Metscode as an MCP server for other apps)"))
  console.log(c.dim("Any other server: metscode mcp add <name> -- <command…>   or   metscode mcp add <name> --url <https://…>"))
}

// ---------- projects ----------

type Projects = { projects: Record<string, { path: string; model?: string; theme?: string }> }
function projectsCmd(args: string[]) {
  const data = readJSON<Projects>(PROJECTS_FILE, { projects: {} })
  const sub = args[0] ?? "list"
  if (sub === "add" && args[1]) {
    const dir = path.resolve(args[2] ?? process.cwd())
    const model = flag(args, "model")
    data.projects[args[1]] = { path: dir, ...(model ? { model } : {}) }
    writeJSON(PROJECTS_FILE, data)
    const local = path.join(dir, "metscode.json")
    if (!existsSync(local)) writeJSON(local, { $schema: "https://opencode.ai/config.json", ...(model ? { model } : {}) })
    return console.log(`${c.ok("✓")} Project ${c.b(args[1])} → ${dir}  ${c.dim("(its own settings: " + local + ")")}`)
  }
  if (sub === "remove" && args[1]) {
    delete data.projects[args[1]]
    writeJSON(PROJECTS_FILE, data)
    return console.log(`${c.ok("✓")} Removed ${args[1]} (its files are untouched)`)
  }
  const names = Object.keys(data.projects)
  if (!names.length) return console.log(`No projects yet. ${c.b("metscode projects add <name> [folder] [--model provider/model]")}`)
  for (const name of names) console.log(`  ${c.p(name.padEnd(16))} ${data.projects[name].path}${data.projects[name].model ? c.dim("  " + data.projects[name].model) : ""}`)
  console.log(c.dim("\nmetscode open <name>   opens it with its own settings and sessions"))
}

// ---------- passthrough ----------

function preload() {
  try {
    return Bun.resolveSync("@opentui/solid/preload", path.join(ROOT, "packages/cli"))
  } catch {
    return undefined
  }
}

function runOpencode(args: string[], cwd = process.cwd()): number {
  if (COMPILED) {
    const env = { ...process.env, METSCODE_INNER: "1", METSCODE_ROUTE_FILE: ROUTE_FILE, OPENCODE_CLI_NAME: "metscode" }
    return spawnSync(process.execPath, args, { stdio: "inherit", cwd, env }).status ?? 1
  }
  // The routing preload is always loaded and re-reads route.json on change, so the background
  // server follows "metscode route …" without a restart.
  const preloads = [preload(), path.join(SRC, "route.ts")].filter(Boolean)
  const env: Record<string, string | undefined> = {
    ...process.env,
    OPENCODE_CLI_NAME: "metscode",
    METSCODE_ROUTE_FILE: ROUTE_FILE,
    BUN_OPTIONS: [process.env.BUN_OPTIONS, ...preloads.map((p) => `--preload=${p}`)].filter(Boolean).join(" "),
  }
  const result = spawnSync(process.execPath, [CLI_ENTRY, ...args], { stdio: "inherit", cwd, env })
  return result.status ?? 1
}

function external(cmd: string, args: string[], install: string) {
  if (!onPath(cmd)) {
    console.log(`${cmd} isn't installed. Install it with: ${c.b(install)}`)
    return 1
  }
  return spawnSync(cmd, args, { stdio: "inherit" }).status ?? 1
}

function doctor() {
  const route = readJSON<RouteSettings>(ROUTE_FILE, { mode: "off" })
  console.log(c.b("Metscode doctor"))
  console.log(`  bun ${Bun.version}   config ${existsSync(CONFIG_FILE) ? CONFIG_FILE : c.warn("missing: run metscode setup")}`)
  console.log(`  route: ${describe(route)}`)
  console.log(`  DeepSeek pool keys: ${DEEPSEEK_POOL.filter((h) => hasKey(h.env)).map((h) => h.id).join(", ") || c.dim("none")}`)
  console.log(`  other keys: ${BUILTIN.concat(HOSTS as any).filter((p: any) => p.env.length && hasKey(p.env)).map((p: any) => p.id).join(", ") || c.dim("none")}`)
  for (const [cmd, label] of [["qoder", "Qoder CLI"], ["freebuff", "Freebuff"], ["opencode", "OpenCode"], ["kilo", "Kilo CLI"], ["crush", "Crush"], ["ollama", "Ollama"]])
    console.log(`  ${onPath(cmd) ? c.ok("●") : c.dim("○")} ${label}`)
  console.log(`  ${hasKey(["CODEBUFF_API_KEY"]) ? c.ok("●") : c.dim("○")} Codebuff key`)
}

function help() {
  console.log(`${c.p(c.b("metscode"))} ${c.dim("· opencode with more providers, routing and themes")}

  ${c.b("metscode")}                      open the app here
  ${c.b("metscode accounts")} [connect id]  connect each provider's own plan (free ones first)
  ${c.b("metscode free")}                  everything free: no account, local, free plans
  ${c.b("metscode best")}                  strongest models now, cloud and local
  ${c.b("metscode usage")}                 requests and quota left, per host
  ${c.b("metscode team")} debate|review|delegate|chat "task" --models a,b
  ${c.b("metscode studio")} image|video|reel|gallery   images and video
  ${c.b("metscode web")}                   the same in your browser
  ${c.b("metscode run")} "…" -m p/m#high   one-shot prompt (any opencode command works)
  ${c.b("metscode setup")} [--all]         write providers, pool, agents (runs on first start)
  ${c.b("metscode providers")} [refresh]   ${BUILTIN.length + HOSTS.length}+ providers and what's ready
  ${c.b("metscode pool")} [model|order a,b]  every model served by 2+ hosts, merged
  ${c.b("metscode route")} cloudflare|worker|warp|proxy|off|status|deploy-worker
  ${c.b("metscode theme")} use|new|from-image|list
  ${c.b("metscode connectors")} add|remove|list|serve
  ${c.b("metscode projects")} add|remove|list    ${c.b("metscode open")} <project>
  ${c.b("metscode agents")}                five opencode-family agents you can pick as models
  ${c.b("metscode freebuff")} | ${c.b("qoder")} [args]  launch those CLIs as they are
  ${c.b("metscode doctor")}
  ${c.b("metscode update")} [--check]      get the newest release (checksum verified)`)
}

const COMMANDS = new Set(["setup", "providers", "pool", "route", "theme", "themes", "connectors", "projects", "open", "agents", "freebuff", "qoder", "doctor", "usage", "free", "accounts", "account", "login", "best", "team", "studio", "web", "update", "help", "--help", "-h"])
export const isMetscodeCommand = (cmd?: string) => cmd !== undefined && COMMANDS.has(cmd)

/** First start: write providers, pool and agents before anything else. */
export async function firstRun(cmd?: string) {
  if (existsSync(CONFIG_FILE) || cmd === "setup" || cmd === "help" || cmd === "--help" || cmd === "-h" || cmd === "serve" || cmd === "--version" || cmd === "-v" || cmd === "version" || cmd === "update") return
  await setup([])
}

export async function main(argv = process.argv.slice(2)) {
  const [cmd, ...rest] = argv
  await firstRun(cmd)
  switch (cmd) {
    case "setup":
      return setup(rest)
    case "providers":
      return providersCmd(rest)
    case "pool":
      return poolCmd(rest)
    case "route":
      return routeCmd(rest)
    case "theme":
    case "themes":
      return themeCmd(rest)
    case "connectors":
      return connectorsCmd(rest)
    case "projects":
      return projectsCmd(rest)
    case "open": {
      const p = readJSON<Projects>(PROJECTS_FILE, { projects: {} }).projects[rest[0] ?? ""]
      if (!p) return console.log(`No project "${rest[0]}". metscode projects list`)
      process.exitCode = runOpencode(rest.slice(1), p.path)
      return
    }
    case "agents":
      console.log(c.b("Agents you can pick like a model (each uses its own install and sign-in):"))
      for (const a of AGENTS) console.log(`  ${c.p(`${a.id}/default`.padEnd(24))} ${a.name}  ${c.dim(a.install)}`)
      console.log(c.dim('\nmetscode run -m agent-kilo/default#high "fix the failing test"'))
      return
    case "freebuff":
      process.exitCode = external("freebuff", rest, "npm i -g freebuff")
      return
    case "qoder":
      process.exitCode = external(onPath("qoder") || !onPath("qodercli") ? "qoder" : "qodercli", rest, "curl -fsSL https://qoder.com/install | bash   (or npm i -g @qoder-ai/qodercli)")
      return
    case "doctor":
      return doctor()
    case "accounts":
    case "account":
    case "login":
      return accountsCmd(cmd === "login" && rest.length ? ["connect", ...rest] : rest, runOpencode)
    case "usage":
      return usageCmd()
    case "free":
      return freeCmd()
    case "best":
      return modelsCmd()
    case "team":
      return teamCmd(rest)
    case "studio":
      return studioCmd(rest)
    case "web":
      return (await import("./web.ts")).webCmd(rest)
    case "update":
      return (await import("./update.ts")).updateCmd(rest)
    case "help":
    case "--help":
    case "-h":
      help()
      process.exitCode = runOpencode(["--help"])
      return
    default:
      process.exitCode = runOpencode(argv)
  }
}

if (import.meta.main) await main()
