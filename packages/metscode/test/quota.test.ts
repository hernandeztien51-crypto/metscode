import { afterAll, describe, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { createMetsPool } from "../src/pool.ts"
import { Bench, parseDuration, readQuota } from "../src/quota.ts"

describe("quota headers", () => {
  test("durations", () => {
    expect(parseDuration("1m30s")).toBe(90_000)
    expect(parseDuration("250ms")).toBe(250)
    expect(parseDuration("6m0.5s")).toBe(360_500)
    expect(parseDuration("30")).toBe(30_000)
    expect(parseDuration("2h")).toBe(7_200_000)
    const epoch = String(Math.floor(Date.now() / 1000) + 120)
    expect(parseDuration(epoch)!).toBeGreaterThan(110_000)
    expect(parseDuration(undefined)).toBeUndefined()
  })
  test("429 waits for retry-after; 0 left waits for the reset; plenty left doesn't wait", () => {
    expect(readQuota(new Headers({ "retry-after": "20" }), 429).waitMs).toBe(20_000)
    expect(readQuota(new Headers({ "x-ratelimit-remaining-requests": "0", "x-ratelimit-reset-requests": "2m" }), 200).waitMs).toBe(120_000)
    expect(readQuota(new Headers({ "x-ratelimit-remaining-requests-day": "0", "x-ratelimit-reset-requests-day": "5h" }), 200).waitMs).toBe(18_000_000)
    const ok = readQuota(new Headers({ "x-ratelimit-remaining-requests": "40", "x-ratelimit-limit-requests": "50" }), 200)
    expect(ok.waitMs).toBeUndefined()
    expect(ok.left).toBe(40)
  })
  test("bench is shared between processes through its file", () => {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), "mb-")), "bench.json")
    const a = new Bench(file)
    a.set("groq|x", Date.now() + 60_000)
    a.flush()
    expect(new Bench(file).get("groq|x")).toBeGreaterThan(Date.now())
  })
})

// Two mock hosts: "out" always answers 429 with a one-hour retry-after, "ok" answers.
const hits = { out: 0, ok: 0, low: 0 }
const reply = (name: string, headers: Record<string, string> = {}) =>
  Response.json(
    { id: "1", object: "chat.completion", created: 1, model: "m", choices: [{ index: 0, message: { role: "assistant", content: `from ${name}` }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } },
    { headers },
  )
const server = Bun.serve({
  port: 0,
  fetch(req) {
    const name = new URL(req.url).pathname.split("/")[1] as keyof typeof hits
    hits[name]++
    if (name === "out") return Response.json({ error: { message: "rate limited" } }, { status: 429, headers: { "retry-after": "3600" } })
    if (name === "low") return reply("low", { "x-ratelimit-remaining-requests": "1", "x-ratelimit-limit-requests": "100" })
    return reply("ok", { "x-ratelimit-remaining-requests": "90", "x-ratelimit-limit-requests": "100" })
  },
})
afterAll(() => server.stop(true))
const host = (id: string) => ({ id, baseURL: `http://127.0.0.1:${server.port}/${id}`, model: "m", apiKey: "k" })
const ask = { prompt: [{ role: "user" as const, content: [{ type: "text" as const, text: "hi" }] }] }
const text = (r: any) => r.content.find((p: any) => p.type === "text")?.text

describe("pool keeps going inside each host's limits", () => {
  test("a host that's out sits until its reset; its model falls through to the next one", async () => {
    hits.out = hits.ok = 0
    const pool = createMetsPool({ models: { big: [host("out")], free: [host("ok")] }, fallback: { big: ["free"] } }, new Bench(""))
    expect(text(await pool.languageModel("big").doGenerate(ask as any))).toBe("from ok")
    expect(text(await pool.languageModel("big").doGenerate(ask as any))).toBe("from ok")
    expect(hits.out).toBe(1) // asked once, then left alone for the hour it asked for
    expect(hits.ok).toBe(2)
  })
  test("most-left picks the host with more quota left", async () => {
    hits.low = hits.ok = 0
    const pool = createMetsPool({ strategy: "most-left", models: { m: [host("low"), host("ok")] } }, new Bench(""))
    await pool.languageModel("m").doGenerate(ask as any) // low first (no data yet), learns it has 1% left
    await pool.languageModel("m").doGenerate(ask as any)
    await pool.languageModel("m").doGenerate(ask as any)
    expect(hits.low).toBe(1)
    expect(hits.ok).toBe(2)
  })
})
