// The newer Metscode commands: accounts, usage, free, models, team, studio.
// Kept apart from cli.ts so the web page can use the same pieces.
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { ACCOUNTS, connected, KEYS_FILE, saveKey, type Account } from "./accounts.ts"
import { LOCAL_MODELS, TOP_MODELS } from "./catalog.ts"
import { generate, MOVES, PROVIDERS as STUDIO, readGallery, ready as studioReady, reel, STYLES, writeGalleryPage } from "./studio.ts"
import { runTeam, type Mode } from "./team.ts"
import { Bench } from "./quota.ts"
import { readUsage, summarize, USAGE_FILE } from "./usage.ts"

const c = {
  b: (s: string) => `\x1b[1m${s}\x1b[0m`,
  dim: (s: string) => `\x1b[2m${s}\x1b[0m`,
  ok: (s: string) => `\x1b[32m${s}\x1b[0m`,
  warn: (s: string) => `\x1b[33m${s}\x1b[0m`,
  p: (s: string) => `\x1b[38;5;141m${s}\x1b[0m`,
}
export const onPath = (cmd: string) =>
  (process.env.PATH ?? "").split(path.delimiter).some((d) => d && (existsSync(path.join(d, cmd)) || existsSync(path.join(d, cmd + ".exe"))))
const flag = (args: string[], name: string) => {
  const i = args.indexOf(`--${name}`)
  if (i < 0) return undefined
  const v = args[i + 1]
  args.splice(i, v && !v.startsWith("--") ? 2 : 1)
  return v && !v.startsWith("--") ? v : "true"
}

/** Open a provider's own page in the browser. Only ever a URL from the ACCOUNTS list. */
export function openURL(url: string) {
  if (process.env.METSCODE_NO_BROWSER === "1") return false
  const cmd = process.platform === "darwin" ? ["open", url] : process.platform === "win32" ? ["cmd", "/c", "start", "", url] : ["xdg-open", url]
  if (process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return false
  return spawnSync(cmd[0]!, cmd.slice(1), { stdio: "ignore" }).status === 0
}

/** Read a line without echoing it (for keys). */
async function secret(question: string): Promise<string> {
  process.stdout.write(question)
  const stdin = process.stdin
  if (!stdin.isTTY) {
    for await (const line of console) return line.trim()
    return ""
  }
  return new Promise((resolve) => {
    let value = ""
    stdin.setRawMode(true)
    stdin.resume()
    const done = (v: string) => {
      stdin.setRawMode(false)
      stdin.pause()
      stdin.off("data", onData)
      process.stdout.write("\n")
      resolve(v.trim())
    }
    const onData = (buf: Buffer) => {
      for (const ch of buf.toString("utf8")) {
        if (ch === "\r" || ch === "\n") return done(value)
        if (ch === "\u0003") return done("")
        if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1)
        else value += ch
      }
    }
    stdin.on("data", onData)
  })
}

// ---------- usage ----------

export interface AccountView {
  id: string
  name: string
  login: Account["login"]
  connected: boolean
  free?: string
  url?: string
  note?: string
  thirdParty?: boolean
  kind?: string
  quota: string[]
  today: { requests: number; limited: number; errors: number }
}

export function accountViews(): AccountView[] {
  const usage = readUsage()
  return ACCOUNTS.map((a) => {
    const hosts = Object.entries(usage).filter(([host]) => a.hosts?.some((h) => host === h || host.endsWith("." + h)))
    const today = { requests: 0, limited: 0, errors: 0 }
    const quota: string[] = []
    for (const [, u] of hosts) {
      today.requests += u.requests
      today.limited += u.limited
      today.errors += u.errors
      quota.push(...summarize(u.headers))
    }
    return { id: a.id, name: a.name, login: a.login, connected: a.login === "local" ? false : connected(a, onPath), free: a.free, url: a.url, note: a.note, thirdParty: a.thirdParty, kind: a.kind, quota, today }
  })
}

export function usageCmd() {
  const usage = readUsage()
  const hosts = Object.entries(usage).sort((a, b) => b[1].last - a[1].last)
  console.log(c.b("Usage today, per host") + c.dim(`  (${USAGE_FILE})`))
  if (!hosts.length) console.log(c.dim("  nothing yet: usage is recorded as you use models"))
  for (const [host, u] of hosts) {
    const left = summarize(u.headers)
    console.log(`  ${c.p(host.padEnd(34))} ${String(u.requests).padStart(5)} req  ${u.limited ? c.warn(`${u.limited} rate-limited`) : ""}${u.errors ? `  ${u.errors} errors` : ""}`)
    for (const line of left) console.log(`  ${" ".repeat(34)} ${c.dim(line)}`)
  }
  const pools = poolUsage()
  if (pools.length) {
    console.log(c.b("\nPer pool (all its hosts together)"))
    for (const p of pools) console.log(`  ${c.p(p.model.padEnd(34))} ${String(p.requests).padStart(5)} req  ${c.dim(`${p.hostsUsed} of ${p.hosts} hosts used today`)}${p.limited ? c.warn(`  ${p.limited} rate-limited, moved to the next host`) : ""}`)
  }
  const out = new Bench().list().sort((a, b) => a.back - b.back)
  if (out.length) {
    console.log(c.b("\nWaiting for their own reset (skipped until then; your next host or model answers)"))
    for (const b of out) {
      const [host, model] = b.key.split("|")
      const mins = Math.max(1, Math.round((b.back - Date.now()) / 60_000))
      console.log(`  ${c.p(host.padEnd(18))} ${c.dim((model ?? "").padEnd(34))} back in ${mins < 90 ? `${mins} min` : `${Math.round(mins / 60)} h`}`)
    }
  }
  console.log(c.b("\nFree plans you have connected"))
  for (const a of accountViews().filter((v) => v.connected && v.free))
    console.log(`  ${c.ok("●")} ${a.name.padEnd(36)} ${c.dim(a.free!)}`)
  console.log(c.dim("\nRemaining quota shows once a host has answered at least one request and sends rate-limit headers."))
}

/** Usage summed over each pooled model's hosts, from the pool section of metscode.json. */
export function poolUsage() {
  const usage = readUsage()
  const dir = process.env.OPENCODE_CONFIG_DIR ?? path.join(process.env.XDG_CONFIG_HOME || path.join(process.env.HOME ?? "", ".config"), "metscode")
  let models: Record<string, { baseURL: string }[]> = {}
  try {
    models = JSON.parse(readFileSync(path.join(dir, "metscode.json"), "utf8")).providers?.pool?.settings?.models ?? {}
  } catch {}
  return Object.entries(models)
    .map(([model, hosts]) => {
      const seen = hosts.map((h) => usage[new URL(h.baseURL).host]).filter(Boolean)
      return { model, hosts: hosts.length, hostsUsed: seen.length, requests: seen.reduce((n, u) => n + u!.requests, 0), limited: seen.reduce((n, u) => n + u!.limited, 0) }
    })
    .filter((p) => p.requests > 0)
}

// ---------- free ----------

export function freeCmd() {
  const views = accountViews()
  const section = (title: string, list: AccountView[]) => {
    console.log(c.b(title))
    for (const v of list) console.log(`  ${v.connected ? c.ok("●") : c.dim("○")} ${v.name.padEnd(36)} ${c.dim(v.free ?? "")}${v.note ? c.warn(`\n      ${v.note}`) : ""}`)
  }
  section("No account needed", views.filter((v) => v.login === "none"))
  section("\nRuns on your computer", views.filter((v) => v.login === "local"))
  section("\nFree plan, sign in or make a key on the provider's own page", views.filter((v) => (v.login === "key" || v.login === "oauth") && v.kind !== "agent" && v.kind !== "video" && !/^paid|pay as you go/.test(v.free ?? "")))
  section("\nAgents with their own free plans", views.filter((v) => v.kind === "agent" && v.login !== "key"))
  console.log(c.dim("\nConnect one: metscode accounts connect <id>   ·   free models: metscode run -m opencode/deepseek-v4.1-flash-free \"hi\""))
}

// ---------- accounts ----------

export async function accountsCmd(args: string[], runOpencode: (args: string[]) => number) {
  const noOpen = flag(args, "no-open")
  const [sub = "list", id] = args
  if (sub === "list" || sub === "status") {
    console.log(c.b("Connect accounts") + c.dim("  · you sign in on each provider's own page; keys stay on this computer"))
    let group = ""
    for (const v of accountViews()) {
      const g = v.login === "none" ? "No account" : v.login === "local" ? "On your computer" : v.kind === "agent" ? "Agents" : v.kind === "image" || v.kind === "video" ? "Images and video" : /^paid/.test(v.free ?? "") || /pay as you go/.test(v.free ?? "") ? "Paid, your key" : "Free plans"
      if (g !== group) console.log(c.b(`\n${(group = g)}`))
      const mark = v.connected ? c.ok("● connected") : v.login === "none" ? c.ok("● ready") : c.dim("○")
      console.log(`  ${mark.padEnd(22)} ${c.p(v.id.padEnd(15))} ${v.name}${v.thirdParty ? c.warn("  third-party keyless") : ""}`)
      if (v.free) console.log(`  ${" ".repeat(13)}${c.dim(v.free)}`)
      if (v.quota.length) console.log(`  ${" ".repeat(13)}${c.ok(v.quota.join(" · "))}`)
    }
    console.log(c.dim(`\nmetscode accounts connect <id>   ·   metscode accounts remove <id>   ·   keys: ${KEYS_FILE()}`))
    return
  }
  const a = ACCOUNTS.find((x) => x.id === id)
  if (!a) return console.log(`Which account? ${ACCOUNTS.map((x) => x.id).join(", ")}`)
  if (sub === "remove" || sub === "disconnect") {
    for (const env of a.env) saveKey(env, undefined)
    console.log(`Removed ${a.name}'s saved key from Metscode. ${a.login === "oauth" ? "To sign out of the built-in login: metscode auth logout" : ""}`)
    return
  }
  if (sub !== "connect" && sub !== "add") return console.log("metscode accounts list | connect <id> | remove <id>")
  console.log(c.b(`Connect ${a.name}`))
  if (a.free) console.log(c.dim(`Plan: ${a.free}`))
  if (a.note) console.log(c.warn(a.note))
  switch (a.login) {
    case "none":
      console.log(c.ok("Nothing to connect: it works without an account."))
      return
    case "local":
      console.log(`Install it from ${a.url}, start it, then run ${c.b("metscode setup")} so Metscode finds it.`)
      if (!noOpen && a.url) openURL(a.url)
      return
    case "oauth":
      console.log("Opening the provider's own sign-in. You finish it in your browser.")
      process.exitCode = runOpencode(a.command!)
      return
    case "cli": {
      const [cmd, ...rest] = a.command!
      if (a.env.length && !onPath(cmd!)) {
        console.log(`${cmd} isn't installed. You can paste a token from ${c.b(a.url!)} instead.`)
        if (!noOpen && a.url) openURL(a.url)
        const value = await secret(`${a.env[0]}: `)
        if (value) saveKey(a.env[0]!, value), console.log(c.ok(`Saved. ${a.name} is connected.`))
        return
      }
      if (!onPath(cmd!)) return console.log(`${cmd} isn't installed. Install it first (see metscode agents).`)
      console.log(`Starting ${cmd}'s own sign-in. Sign in there, then come back.`)
      process.exitCode = spawnSync(cmd!, rest, { stdio: "inherit" }).status ?? 1
      return
    }
    case "key": {
      console.log(`1. Sign in and make a key on the provider's page: ${c.b(a.url!)}`)
      if (!noOpen && a.url && openURL(a.url)) console.log(c.dim("   (opened in your browser)"))
      console.log("2. Paste it here. It's hidden as you type and saved only on this computer.")
      const value = await secret(`${a.env[0]}: `)
      if (!value) return console.log("Nothing saved.")
      saveKey(a.env[0]!, value)
      console.log(c.ok(`Saved. ${a.name} is connected.`) + c.dim(" Run metscode setup to add its models."))
      return
    }
  }
}

// ---------- models ----------

export function modelsCmd() {
  console.log(c.b("Strongest models now") + c.dim("  (BenchLM weighted coding score, 2026-12-08; higher is better)"))
  for (const [i, m] of TOP_MODELS.entries()) {
    const score = m.score ? String(m.score).padStart(5) : "    ·"
    console.log(`  ${String(i + 1).padStart(2)}. ${score}  ${m.name.padEnd(22)} ${c.dim(m.open ? "open weights" : "closed")}  ${m.use ? c.p(m.use) : ""}`)
    console.log(`       ${" ".repeat(5)} ${c.dim(m.via)}`)
  }
  console.log(c.b("\nLargest models you can run at home (Ollama)"))
  for (const m of LOCAL_MODELS) console.log(`  ${c.p(`ollama pull ${m.tag}`.padEnd(30))} ${m.name}  ${c.dim(m.memory)}`)
  console.log(c.dim("\nFree right now with no account: opencode/deepseek-v4.1-flash-free (the top open-weight coder), opencode/big-pickle"))
  console.log(c.dim("Never stuck: pool/auto uses the strongest model you can reach, and when a host says you're out it waits for that"))
  console.log(c.dim("host's reset and moves to your next account, then the free mix, then your own computer. See metscode usage."))
}

// ---------- team ----------

export async function teamCmd(args: string[]) {
  const models = (flag(args, "models") ?? "").split(",").filter(Boolean)
  const rounds = Number(flag(args, "rounds") ?? 2)
  const judge = flag(args, "judge")
  const [mode, ...words] = args
  const task = words.join(" ")
  if (!mode || !["debate", "review", "delegate", "chat"].includes(mode) || !task) {
    console.log(`${c.b("metscode team")} debate|review|delegate|chat "task" --models a,b[,c] [--rounds 2] [--judge model]

  debate    models argue, then a judge gives the verdict
  review    the first model writes (it can edit files), the second reviews until it says APPROVED
  delegate  the first model splits the job, the others each take a part, the first merges
  chat      a round-robin group chat

  Members can be any model, pool or agent: opencode/big-pickle, pool/deepseek-v4.1-flash, agent-qoder/default`)
    return
  }
  const list = models.length ? models : ["opencode/deepseek-v4.1-flash-free", "opencode/big-pickle"]
  console.log(c.dim(`${mode} · ${list.join(" vs ")}\n`))
  const log = await runTeam({
    mode: mode as Mode,
    task,
    models: list,
    rounds,
    judge,
    onMessage: (m) => {
      console.log(`${c.p(c.b(m.from))} ${c.dim(`(${m.role}, ${(m.ms / 1000).toFixed(1)}s)`)}`)
      console.log(m.error ? c.warn(m.error) : m.text)
      console.log()
    },
  })
  const failed = log.filter((m) => m.error).length
  console.log(c.dim(`${log.length} messages${failed ? `, ${failed} failed` : ""}`))
}

// ---------- studio ----------

export async function studioCmd(args: string[]) {
  const provider = flag(args, "provider")
  const model = flag(args, "model")
  const style = flag(args, "style")
  const move = flag(args, "move")
  const size = flag(args, "size")
  const seconds = flag(args, "seconds")
  const image = flag(args, "image")
  const [sub = "help", ...words] = args
  const [width, height] = size ? size.split("x").map(Number) : []
  switch (sub) {
    case "styles":
      for (const [k, v] of Object.entries(STYLES)) console.log(`  ${c.p(k.padEnd(12))} ${c.dim(v)}`)
      return
    case "moves":
      for (const [k, v] of Object.entries(MOVES)) console.log(`  ${c.p(k.padEnd(12))} ${c.dim(v)}`)
      return
    case "providers":
      for (const p of STUDIO)
        console.log(`  ${studioReady(p) ? c.ok("●") : c.dim("○")} ${c.p(p.id.padEnd(13))} ${p.name.padEnd(40)} ${c.dim(p.kinds.join(" + "))}${p.needs.length ? c.dim(`  needs ${p.needs.join(" or ")}`) : ""}`)
      return
    case "image":
    case "video": {
      const prompt = words.join(" ")
      if (!prompt) return console.log(`metscode studio ${sub} "a prompt" [--style cinematic] ${sub === "video" ? "[--move orbit] [--seconds 5] [--image start.jpg]" : "[--size 1024x1024]"} [--provider id]`)
      const r = await generate({ kind: sub, prompt, provider, model, style, move, width, height, seconds: seconds ? Number(seconds) : undefined, image })
      console.log(`${c.ok("Saved")} ${r.file}  ${c.dim(`${r.provider} · ${r.model} · ${(r.ms / 1000).toFixed(1)}s`)}`)
      return
    }
    case "reel": {
      // Shots separated by " | ", each optionally ending in [move].
      const shots = words.join(" ").split("|").map((s) => {
        const m = s.trim().match(/^(.*?)\s*(?:\[(\w[\w-]*)\])?$/)!
        return { prompt: m[1]!, move: m[2] ?? move }
      }).filter((s) => s.prompt)
      if (shots.length < 1) return console.log('metscode studio reel "shot one [push-in] | shot two [orbit] | shot three" [--style cinematic]')
      const result = await reel({ shots, style, provider, model }, (i, r) => console.log(`  shot ${i + 1}: ${r.file} ${c.dim(`(${(r.ms / 1000).toFixed(1)}s)`)}`))
      console.log(result.joined ? `${c.ok("Reel")} ${result.joined}` : c.dim("Install ffmpeg to join the shots into one video and chain each shot from the last frame."))
      return
    }
    case "gallery": {
      const page = writeGalleryPage()
      console.log(`${readGallery().items.length} pieces · ${page}`)
      if (flag(words, "open") || words.includes("open")) openURL(`file://${page}`)
      return
    }
    default:
      console.log(`${c.b("Metscode Studio")} ${c.dim("· images, video and multi-shot reels from any connected provider")}

  metscode studio image "a lighthouse in a storm" --style cinematic
  metscode studio video "a fox in the snow" --move orbit --seconds 5
  metscode studio reel "a city at dawn [crane-up] | a cafe opening [push-in] | a cup of coffee [orbit]"
  metscode studio gallery [open]        metscode studio styles | moves | providers

  With no account it uses Pollinations for images (third-party: your prompt goes to them).
  Video needs one of: fal, replicate, openai, google (metscode accounts connect fal).`)
  }
}
