// Tests for the Android app's pool and agent (app/assets/pool.js, agent.js) against local mock hosts.
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createRequire } from "node:module"
const require = createRequire(import.meta.url)
const { createPool, readQuota, applyEffort } = require("../app/assets/pool.js")
const { runAgent } = require("../app/assets/agent.js")

type Plan = { status?: number; headers?: Record<string, string>; delay?: number; text?: string; tool?: { name: string; args: string }; failMidway?: boolean; think?: string }
const plans: Record<string, Plan[]> = {}
const seen: { host: string; auth: string | null; body: any }[] = []
let server: ReturnType<typeof Bun.serve>
let base = ""

function sse(objs: any[]) {
  return objs.map((o) => `data: ${JSON.stringify(o)}\n\n`).join("") + "data: [DONE]\n\n"
}

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    async fetch(req) {
      const host = new URL(req.url).pathname.split("/")[1]
      const body = await req.json().catch(() => ({}))
      seen.push({ host, auth: req.headers.get("authorization"), body })
      const plan = (plans[host] ?? []).shift() ?? { text: `hi from ${host}` }
      if (plan.delay) await Bun.sleep(plan.delay)
      if (plan.status && plan.status !== 200) return new Response(JSON.stringify({ error: { message: "busy" } }), { status: plan.status, headers: plan.headers })
      const parts: any[] = []
      if (plan.think) parts.push({ choices: [{ delta: { reasoning_content: plan.think } }] })
      if (plan.tool) {
        parts.push({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: plan.tool.name, arguments: plan.tool.args.slice(0, 5) } }] } }] })
        parts.push({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: plan.tool.args.slice(5) } }] }, finish_reason: "tool_calls" }] })
      } else {
        const t = plan.text ?? "ok"
        parts.push({ choices: [{ delta: { content: t.slice(0, 3) } }] })
        if (plan.failMidway) {
          return new Response(`data: ${JSON.stringify(parts[parts.length - 1])}\n\ndata: {"error":{"message":"overloaded","code":503}}\n\n`, { headers: { "content-type": "text/event-stream", ...plan.headers } })
        }
        parts.push({ choices: [{ delta: { content: t.slice(3) }, finish_reason: "stop" }] })
      }
      return new Response(sse(parts), { headers: { "content-type": "text/event-stream", ...plan.headers } })
    },
  })
  base = `http://127.0.0.1:${server.port}`
})
afterAll(() => server.stop(true))

async function net(req: any) {
  const res = await fetch(req.url, { method: req.method, headers: req.headers, body: req.body || undefined, signal: req.signal })
  const headers: Record<string, string> = {}
  res.headers.forEach((v, k) => (headers[k.toLowerCase()] = v))
  req.onHead?.(res.status, headers)
  const reader = res.body!.getReader()
  const dec = new TextDecoder()
  for (;;) {
    const r = await reader.read()
    if (r.done) break
    req.onChunk?.(dec.decode(r.value, { stream: true }))
  }
  return { status: res.status, headers }
}

function memory(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init))
  let gets = 0
  return { get: (k: string) => (gets++, m.get(k) ?? null), set: (k: string, v: string) => void m.set(k, v), m, gets: () => gets }
}

function catalog() {
  const h = (id: string, extra: any = {}) => ({ name: id.toUpperCase(), baseURL: `${base}/${id}`, env: [`${id.toUpperCase()}_KEY`], effort: "reasoning_effort", ...extra })
  return {
    generated: "test",
    chain: ["big", "small"],
    hosts: {
      a: h("a"),
      b: h("b"),
      c: h("c", { effort: "thinking" }),
      zen: h("zen", { publicKey: "public" }),
      ovh: { ...h("ovh"), anonymous: true },
      free: { ...h("free"), env: [], keyless: true },
    },
    pools: {
      big: { name: "Big", reasoning: true, hosts: { a: "big-a", b: "big-b", c: "big-c" } },
      small: { name: "Small", reasoning: false, hosts: { zen: "small-zen", ovh: "small-ovh", free: "small-free" } },
    },
    accounts: [],
  }
}
function reset() {
  for (const k of Object.keys(plans)) delete plans[k]
  seen.length = 0
}
const keysAll = JSON.stringify({ A_KEY: "ka", B_KEY: "kb", C_KEY: "kc" })

describe("android pool", () => {
  test("a busy host is skipped until its own reset time, and the next one answers", async () => {
    reset()
    plans.a = [{ status: 429, headers: { "retry-after": "30" } }]
    let t = 1_000_000
    const pool = createPool({ catalog: catalog(), net, store: memory({ keys: keysAll, settings: JSON.stringify({ fastestFirst: false }) }), now: () => t })
    const r = await pool.chat({ model: "pool/big", messages: [{ role: "user", content: "x" }] })
    expect(r.host).toBe("b")
    expect(r.content).toBe("hi from b")
    expect(r.tried.map((x: any) => [x.host, x.ok, x.status])).toEqual([["a", false, 429], ["b", true, undefined]])
    expect(pool.bench()["a|big-a"]).toBe(t + 30_000)
    // while A rests it goes last; after 30 s it's back in front
    expect(pool.order("pool/big").map((x: any) => x.host)).toEqual(["b", "c", "a"])
    t += 31_000
    expect(pool.order("pool/big").map((x: any) => x.host)).toEqual(["a", "b", "c"])
  })

  test("pool/auto walks the chain: strongest pool first, then the free hosts", async () => {
    reset()
    const pool = createPool({ catalog: catalog(), net, store: memory({}) })
    // no keys: the big pool has no usable host, the free pool does
    const r = await pool.chat({ model: "pool/auto", messages: [{ role: "user", content: "x" }] })
    expect(["zen", "ovh", "free"]).toContain(r.host)
    expect(pool.route("pool/auto").length).toBe(6)
    expect(pool.order("pool/auto").map((x: any) => x.host).sort()).toEqual(["free", "ovh", "zen"])
  })

  test("free hosts get the right credentials: Zen's public key, OVH with no header at all", async () => {
    reset()
    plans.zen = [{ status: 500 }]
    plans.ovh = [{ status: 500 }]
    const pool = createPool({ catalog: catalog(), net, store: memory({ settings: JSON.stringify({ fastestFirst: false }) }) })
    const r = await pool.chat({ model: "pool/small", messages: [{ role: "user", content: "x" }] })
    expect(r.host).toBe("free")
    expect(seen.map((s) => [s.host, s.auth])).toEqual([["zen", "Bearer public"], ["ovh", null], ["free", null]])
  })

  test("fastest host first: each host is tried once, then the quickest leads, and the phone remembers", async () => {
    reset()
    plans.a = [{ delay: 300 }]
    plans.b = [{ delay: 20 }, { delay: 20 }]
    plans.c = [{ delay: 150 }]
    const store = memory({ keys: keysAll })
    const pool = createPool({ catalog: catalog(), net, store, cache: null })
    const hosts: string[] = []
    for (let i = 0; i < 4; i++) hosts.push((await pool.chat({ model: "pool/big", messages: [{ role: "user", content: String(i) }] })).host)
    // untried hosts go first, so calls 1 to 3 measure a, b, c; call 4 goes to the fastest
    expect(hosts).toEqual(["a", "b", "c", "b"])
    expect(pool.order("pool/big").map((x: any) => x.host)).toEqual(["b", "c", "a"])
    expect(pool.speed()["a|big-a"]).toBeGreaterThan(250)
    expect(pool.speed()["b|big-b"]).toBeLessThan(150)
    pool.flush()
    const again = createPool({ catalog: catalog(), net, store, cache: null })
    expect(again.order("pool/big").map((x: any) => x.host)).toEqual(["b", "c", "a"])
    const listed = createPool({ catalog: catalog(), net, store: memory({ keys: keysAll, speed: store.m.get("speed")!, settings: JSON.stringify({ fastestFirst: false }) }) })
    expect(listed.order("pool/big").map((x: any) => x.host)).toEqual(["a", "b", "c"])
  })

  test("a repeated question is answered from saved answers with no request", async () => {
    reset()
    const cache = memory()
    const pool = createPool({ catalog: catalog(), net, store: memory({ keys: keysAll }), cache })
    const q = { model: "pool/big", messages: [{ role: "user", content: "same question" }] }
    const first = await pool.chat(q)
    const n = seen.length
    let streamed = ""
    const second = await pool.chat(q, { delta: (d: string) => (streamed += d) })
    expect(seen.length).toBe(n)
    expect(second.cached).toBe(true)
    expect(second.content).toBe(first.content)
    expect(streamed).toBe(first.content)
    // a different question is a new request; turning saving off means no cache reads
    await pool.chat({ ...q, messages: [{ role: "user", content: "other" }] })
    expect(seen.length).toBe(n + 1)
    const off = createPool({ catalog: catalog(), net, store: memory({ keys: keysAll, settings: JSON.stringify({ cache: false }) }), cache })
    const before = cache.gets()
    await off.chat(q)
    expect(cache.gets()).toBe(before)
  })

  test("tool calls arrive whole and are never saved as answers", async () => {
    reset()
    plans.a = [{ tool: { name: "write_file", args: '{"path":"a.txt","content":"hi"}' } }, { tool: { name: "write_file", args: '{"path":"a.txt","content":"hi"}' } }]
    const cache = memory()
    const pool = createPool({ catalog: catalog(), net, store: memory({ keys: keysAll, settings: JSON.stringify({ fastestFirst: false }) }), cache })
    const q = { model: "pool/big", messages: [{ role: "user", content: "t" }], tools: [{ type: "function", function: { name: "write_file", parameters: {} } }] }
    const r = await pool.chat(q)
    expect(r.toolCalls).toEqual([{ id: "c1", type: "function", function: { name: "write_file", arguments: '{"path":"a.txt","content":"hi"}' } }])
    expect(cache.m.size).toBe(0)
  })

  test("a host that breaks off mid-answer is dropped and the answer restarts on the next one", async () => {
    reset()
    plans.a = [{ text: "partial answer", failMidway: true }]
    const resets: any[] = []
    let text = ""
    const pool = createPool({ catalog: catalog(), net, store: memory({ keys: keysAll, settings: JSON.stringify({ fastestFirst: false }) }) })
    const r = await pool.chat({ model: "pool/big", messages: [{ role: "user", content: "x" }] }, { delta: (d: string) => (text += d), reset: (i: any) => (resets.push(i), (text = "")) })
    expect(resets).toEqual([{ host: "a" }])
    expect(r.host).toBe("b")
    expect(text).toBe("hi from b")
  })

  test("thinking text is passed through separately", async () => {
    reset()
    plans.a = [{ think: "let me see", text: "answer" }]
    let think = ""
    const pool = createPool({ catalog: catalog(), net, store: memory({ keys: keysAll, settings: JSON.stringify({ fastestFirst: false }) }) })
    const r = await pool.chat({ model: "pool/big", messages: [{ role: "user", content: "x" }] }, { reasoning: (d: string) => (think += d) })
    expect(think).toBe("let me see")
    expect(r.content).toBe("answer")
  })

  test("effort goes to each host in its own format", async () => {
    reset()
    plans.a = [{ status: 503 }]
    plans.b = [{ status: 503 }]
    const pool = createPool({ catalog: catalog(), net, store: memory({ keys: keysAll, settings: JSON.stringify({ fastestFirst: false }) }) })
    await pool.chat({ model: "pool/big", effort: "high", messages: [{ role: "user", content: "x" }] })
    expect(seen[0].body.reasoning_effort).toBe("high")
    expect(seen[2].body.thinking).toEqual({ type: "enabled" })
    expect(applyEffort({}, "openrouter", "max")).toEqual({ reasoning: { effort: "high" } })
    expect(applyEffort({}, "thinking", "off")).toEqual({ thinking: { type: "disabled" } })
    expect(applyEffort({ reasoning_effort: "x" }, "none", "high")).toEqual({})
  })

  test("rate-limit headers: out-of-quota answers bench the host even on 200", () => {
    expect(readQuota({ "x-ratelimit-remaining-requests": "0", "x-ratelimit-reset-requests": "1m30s" }, 200, 0).waitMs).toBe(90_000)
    expect(readQuota({ "retry-after-ms": "1500" }, 429, 0).waitMs).toBe(1500)
    expect(readQuota({ "x-ratelimit-remaining-requests-day": "0", "x-ratelimit-reset-requests-day": "2h" }, 200, 0).waitMs).toBe(7_200_000)
    expect(readQuota({ "x-ratelimit-remaining-requests": "12" }, 200, 0)).toEqual({ left: 12 })
  })

  test("with no usable host the error says how to fix it", async () => {
    reset()
    const pool = createPool({ catalog: catalog(), net, store: memory({}) })
    await expect(pool.chat({ model: "pool/big", messages: [] })).rejects.toThrow(/Add a free key under Accounts/)
  })
})

describe("android agent", () => {
  function memfs() {
    const files: Record<string, string> = {}
    const ran: string[] = []
    return {
      files,
      ran,
      list: () => Object.keys(files).join("\n"),
      read: (p: string) => {
        if (!(p in files)) throw new Error("No such file: " + p)
        return files[p]
      },
      write: (p: string, c: string) => void (files[p] = c),
      run: async (c: string) => (ran.push(c), { code: 0, out: "ran " + c }),
    }
  }

  test("writes, edits and finishes; a declined command is not run", async () => {
    reset()
    plans.a = [
      { tool: { name: "write_file", args: '{"path":"tip.html","content":"<b>tip 10%</b>"}' } },
      { tool: { name: "edit_file", args: '{"path":"tip.html","old_text":"10%","new_text":"15%"}' } },
      { tool: { name: "run_command", args: '{"command":"rm -rf /"}' } },
      { text: "Made tip.html with a 15% tip." },
    ]
    const fs = memfs()
    const pool = createPool({ catalog: catalog(), net, store: memory({ keys: keysAll, settings: JSON.stringify({ fastestFirst: false }) }) })
    const history: any[] = [{ role: "user", content: "make a tip page" }]
    const asked: string[] = []
    const tools: string[] = []
    const r = await runAgent(pool, fs, history, { model: "pool/big" }, { approve: async (c: string) => (asked.push(c), false), tool: (n: string) => tools.push(n) })
    expect(r.content).toBe("Made tip.html with a 15% tip.")
    expect(fs.files["tip.html"]).toBe("<b>tip 15%</b>")
    expect(asked).toEqual(["rm -rf /"])
    expect(fs.ran).toEqual([])
    expect(tools).toEqual(["write_file", "edit_file", "run_command"])
    expect(history.filter((m) => m.role === "tool").map((m) => m.content)).toEqual(["wrote tip.html (14 chars)", "edited tip.html", "The user declined to run this command."])
    // tool definitions went to the host every step
    expect(seen.every((s) => Array.isArray(s.body.tools) && s.body.tools.length === 5)).toBe(true)
  })

  test("an allowed command runs and its output goes back to the model", async () => {
    reset()
    plans.a = [{ tool: { name: "run_command", args: '{"command":"ls"}' } }, { text: "done" }]
    const fs = memfs()
    const pool = createPool({ catalog: catalog(), net, store: memory({ keys: keysAll, settings: JSON.stringify({ fastestFirst: false }) }) })
    const history: any[] = [{ role: "user", content: "list" }]
    await runAgent(pool, fs, history, { model: "pool/big" }, { approve: async () => true })
    expect(fs.ran).toEqual(["ls"])
    expect(history.find((m) => m.role === "tool").content).toBe("exit 0\nran ls")
  })
})
