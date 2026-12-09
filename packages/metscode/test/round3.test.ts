import { describe, expect, test } from "bun:test"
import { mkdtempSync, statSync } from "node:fs"
import os from "node:os"
import path from "node:path"

const dir = mkdtempSync(path.join(os.tmpdir(), "metscode-r3-"))
process.env.OPENCODE_CONFIG_DIR = dir
process.env.METSCODE_STUDIO_DIR = path.join(dir, "studio")

const { ACCOUNTS, loadKeys, readKeys, saveKey, KEYS_FILE } = await import("../src/accounts.ts")
const { summarize } = await import("../src/usage.ts")
const { runTeam } = await import("../src/team.ts")
const { TOP_MODELS, POOLS, HOSTS } = await import("../src/catalog.ts")

describe("accounts", () => {
  test("every account links to the provider's own https page", () => {
    for (const a of ACCOUNTS) expect(a.url?.startsWith("https://")).toBe(true)
  })
  test("keys are saved readable only by you and loaded back, shell wins", () => {
    saveKey("GROQ_API_KEY", "k1")
    expect(readKeys().GROQ_API_KEY).toBe("k1")
    if (process.platform !== "win32") expect(statSync(KEYS_FILE()).mode & 0o777).toBe(0o600)
    delete process.env.GROQ_API_KEY
    process.env.CEREBRAS_API_KEY = "shell"
    saveKey("CEREBRAS_API_KEY", "file")
    process.env.CEREBRAS_API_KEY = "shell"
    loadKeys()
    expect(process.env.GROQ_API_KEY).toBe("k1")
    expect(process.env.CEREBRAS_API_KEY).toBe("shell")
    saveKey("GROQ_API_KEY", undefined)
    expect(readKeys().GROQ_API_KEY).toBeUndefined()
  })
  test("third-party keyless providers say so", () => {
    for (const a of ACCOUNTS.filter((x) => x.thirdParty)) expect(a.note).toContain("third party")
    for (const h of HOSTS.filter((x: any) => x.thirdParty)) expect((h as any).note).toContain("prompts go to")
  })
})

describe("usage", () => {
  test("reads OpenAI-style rate-limit headers", () => {
    const lines = summarize({ "x-ratelimit-remaining-requests": "990", "x-ratelimit-limit-requests": "1000", "x-ratelimit-reset-requests": "12s" })
    expect(lines[0]).toContain("990 of 1000")
  })
})

describe("team", () => {
  const fake = async (prompt: string, o: { model: string }) => ({ text: o.model === "b" && prompt.includes("reviewing") ? "APPROVED" : `${o.model} says ok`, tokens: { input: 1, output: 1 }, cost: 0, ms: 1, session: "s" })
  test("debate ends with a verdict", async () => {
    const log = await runTeam({ mode: "debate", task: "x", models: ["a", "b"], rounds: 1, asker: fake as any })
    expect(log.at(-1)!.role).toBe("verdict")
  })
  test("review stops when the reviewer approves", async () => {
    const log = await runTeam({ mode: "review", task: "x", models: ["a", "b"], rounds: 3, asker: fake as any })
    expect(log.length).toBeLessThanOrEqual(3)
  })
})

describe("catalog", () => {
  test("top models are ranked and pooled ids exist", () => {
    for (const m of TOP_MODELS.filter((m) => m.use?.startsWith("pool/"))) expect(POOLS[m.use!.slice(5)]).toBeDefined()
  })
})
