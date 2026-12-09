import { afterAll, describe, expect, test } from "bun:test"
import { createMetsPool, pickLocalModel } from "../src/pool.ts"
import { Bench } from "../src/quota.ts"
import { AUTO_CHAIN, POOLS, POOL_HOSTS, TOP_MODELS } from "../src/catalog.ts"

const seen: { path: string; auth: string | null; model?: string }[] = []
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const url = new URL(req.url)
    if (url.pathname === "/local/api/tags")
      return Response.json({ models: [{ name: "small:7b", size: 4e9 }, { name: "nomic-embed-text", size: 9e9 }, { name: "big:70b", size: 40e9 }] })
    const body = req.method === "POST" ? ((await req.json()) as { model: string }) : undefined
    seen.push({ path: url.pathname, auth: req.headers.get("authorization"), model: body?.model })
    return Response.json({
      id: "x", object: "chat.completion", created: 0, model: body?.model ?? "",
      choices: [{ index: 0, message: { role: "assistant", content: `from ${body?.model}` }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    })
  },
})
afterAll(() => server.stop(true))
const base = (p: string) => `http://127.0.0.1:${server.port}/${p}/v1`
const ask = { prompt: [{ role: "user" as const, content: [{ type: "text" as const, text: "hi" }] }] }
const text = (r: any) => r.content.find((p: any) => p.type === "text")?.text

describe("round 6: more ways in", () => {
  test("a documented no-key host gets no Authorization header, and your key when you set one", async () => {
    delete process.env.METS_TEST_ANON_KEY
    const host = { id: "anon", baseURL: base("anon"), model: "m", apiKeyEnv: "METS_TEST_ANON_KEY", anonymous: true }
    seen.length = 0
    await createMetsPool({ models: { m: [host] } }, new Bench("")).languageModel("m").doGenerate(ask as any)
    expect(seen.at(-1)!.auth).toBeNull()
    process.env.METS_TEST_ANON_KEY = "mine"
    await createMetsPool({ models: { m: [host] } }, new Bench("")).languageModel("m").doGenerate(ask as any)
    expect(seen.at(-1)!.auth).toBe("Bearer mine")
    delete process.env.METS_TEST_ANON_KEY
  })
  test("a local host set to auto uses the largest chat model you have", async () => {
    expect(await pickLocalModel(base("local"))).toBe("big:70b")
    const pool = createMetsPool({ models: { m: [{ id: "ollama", baseURL: base("local"), model: "auto", keyless: true, apiKey: "local" }] } }, new Bench(""))
    expect(text(await pool.languageModel("m").doGenerate(ask as any))).toBe("from big:70b")
  })
  test("no local server: that host is skipped and the next one answers", async () => {
    const dead = { id: "ollama", baseURL: "http://127.0.0.1:9/v1", model: "auto", keyless: true, apiKey: "local" }
    const ok = { id: "ok", baseURL: base("ok"), model: "fine", apiKey: "k" }
    const pool = createMetsPool({ models: { m: [dead, ok] } }, new Bench(""))
    expect(text(await pool.languageModel("m").doGenerate(ask as any))).toBe("from fine")
  })
  test("pool/auto starts with the newest open-weight leaders and ends with free and local models", () => {
    expect(AUTO_CHAIN.slice(0, 2)).toEqual(["kimi-k3.1-pro", "glm-5.3"])
    expect(AUTO_CHAIN.at(-1)).toBe("free-mix")
    const free = Object.keys(POOLS["free-mix"].hosts)
    expect(free).toContain("ovh")
    expect(free.at(-1)).toBe("lmstudio")
    expect(POOL_HOSTS.ovh.anonymous).toBe(true)
    for (const m of TOP_MODELS) if (m.use?.startsWith("pool/")) expect(POOLS[m.use.slice(5)]).toBeDefined()
  })
})
