import { afterAll, describe, expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { createMetsPool } from "../src/pool.ts"
import { Bench } from "../src/quota.ts"
import { AnswerCache, cacheable } from "../src/cache.ts"

const calls: Record<string, number> = {}
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const host = new URL(req.url).pathname.split("/")[1]
    calls[host] = (calls[host] ?? 0) + 1
    const body = (await req.json()) as { model: string; stream?: boolean; tools?: unknown[] }
    if (host === "slow") await Bun.sleep(120)
    const tool = host === "tools"
    if (body.stream) {
      const chunk = (delta: object, finish: string | null) =>
        `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 0, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
      const text = chunk({ role: "assistant", content: `streamed by ${host}` }, null) + chunk({}, "stop") + "data: [DONE]\n\n"
      return new Response(text, { headers: { "content-type": "text/event-stream" } })
    }
    const message = tool
      ? { role: "assistant", content: null, tool_calls: [{ id: "t1", type: "function", function: { name: "ls", arguments: "{}" } }] }
      : { role: "assistant", content: `from ${host}` }
    return Response.json({
      id: "x", object: "chat.completion", created: 0, model: body.model,
      choices: [{ index: 0, message, finish_reason: tool ? "tool_calls" : "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    })
  },
})
afterAll(() => server.stop(true))
const host = (id: string) => ({ id, baseURL: `http://127.0.0.1:${server.port}/${id}/v1`, model: "m", apiKey: "k" })
const ask = (text = "hi") => ({ prompt: [{ role: "user" as const, content: [{ type: "text" as const, text }] }] })
const text = (r: any) => r.content.find((p: any) => p.type === "text")?.text
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "mets-r7-"))

describe("round 7: faster and cheaper", () => {
  test("after one look, the faster host serves first, and it remembers across runs", async () => {
    const dir = tmp()
    const benchFile = path.join(dir, "bench.json")
    const settings = { models: { m: [host("slow"), host("fast")] } }
    const bench = new Bench(benchFile)
    const m = createMetsPool(settings, bench, new AnswerCache("")).languageModel("m")
    // Both are untried, so each gets measured once.
    for (let i = 0; i < 2; i++) await m.doGenerate(ask(`warm ${i}`) as any)
    calls.slow = calls.fast = 0
    for (let i = 0; i < 5; i++) expect(text(await m.doGenerate(ask(`q ${i}`) as any))).toBe("from fast")
    expect(calls.slow).toBe(0)
    bench.flush() // what happens when the process exits
    // A new process reads speed.json and starts with the fast host.
    const again = createMetsPool(settings, new Bench(benchFile), new AnswerCache("")).languageModel("m")
    expect(text(await again.doGenerate(ask("new run") as any))).toBe("from fast")
    expect(fs.existsSync(path.join(dir, "speed.json"))).toBe(true)
  })
  test("fastest-first leaves your own order alone when you turn it off", async () => {
    const pool = createMetsPool({ fastestFirst: false, models: { m: [host("slow"), host("fast")] } }, new Bench(""), new AnswerCache(""))
    expect(text(await pool.languageModel("m").doGenerate(ask() as any))).toBe("from slow")
  })
  test("the same finished request is answered from the cache and costs no quota", async () => {
    const cache = new AnswerCache(tmp())
    const m = createMetsPool({ models: { m: [host("one")] } }, new Bench(""), cache).languageModel("m")
    calls.one = 0
    const first = await m.doGenerate(ask("same question") as any)
    const second = await m.doGenerate(ask("same question") as any)
    expect(text(second)).toBe(text(first))
    expect(calls.one).toBe(1)
    expect((second.providerMetadata as any).metscodePool.host).toBe("cache")
    await m.doGenerate(ask("different question") as any)
    expect(calls.one).toBe(2)
  })
  test("streamed answers replay from the cache too", async () => {
    const cache = new AnswerCache(tmp())
    const m = createMetsPool({ models: { m: [host("stream")] } }, new Bench(""), cache).languageModel("m")
    const read = async () => {
      const { stream } = await m.doStream(ask("stream me") as any)
      let out = ""
      for await (const part of stream as any) if (part.type === "text-delta") out += part.delta
      return out
    }
    calls.stream = 0
    expect(await read()).toBe("streamed by stream")
    expect(await read()).toBe("streamed by stream")
    expect(calls.stream).toBe(1)
  })
  test("answers that call tools are never reused", async () => {
    const cache = new AnswerCache(tmp())
    const m = createMetsPool({ models: { m: [host("tools")] } }, new Bench(""), cache).languageModel("m")
    calls.tools = 0
    await m.doGenerate(ask("list files") as any)
    await m.doGenerate(ask("list files") as any)
    expect(calls.tools).toBe(2)
    expect(cacheable([{ type: "tool-call" }, { type: "finish", finishReason: { unified: "tool-calls" } }] as any)).toBe(false)
    expect(cacheable([{ type: "text" }, { type: "finish", finishReason: { unified: "stop", raw: "stop" } }] as any)).toBe(true)
  })
  test("cache: false turns it off", async () => {
    const m = createMetsPool({ cache: false, models: { m: [host("off")] } }, new Bench(""), new AnswerCache(tmp())).languageModel("m")
    calls.off = 0
    await m.doGenerate(ask("x") as any)
    await m.doGenerate(ask("x") as any)
    expect(calls.off).toBe(2)
  })
})

describe("doctor", () => {
  test("a quick look tells a live host, a turned-down key and a dead host apart", async () => {
    const { checkHost } = await import("../src/cli.ts")
    const s = Bun.serve({ port: 0, fetch: (req) => (req.headers.get("authorization") === "Bearer good" ? Response.json({ data: [] }) : new Response("no", { status: 401 })) })
    const url = `http://127.0.0.1:${s.port}/v1`
    expect(await checkHost(url, "good", false)).toBe("live")
    expect(await checkHost(url, "bad", false)).toBe("key-rejected")
    expect(await checkHost(url, undefined, true)).toBe("live") // a no-key host that lists models only for accounts
    expect(await checkHost("http://127.0.0.1:9/v1", "x", false, 500)).toBe("unreachable")
    s.stop(true)
  })
})
