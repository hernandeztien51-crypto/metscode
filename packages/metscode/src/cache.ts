// Answers to repeated requests, kept on your computer so asking the same thing twice costs no quota.
// Only finished text answers are kept (never tool calls), for a day by default.
import { createHash } from "node:crypto"
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"

export const CACHE_DIR = path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"), "metscode", "answers")
const DAY = 24 * 60 * 60_000

export class AnswerCache {
  hits = 0
  private dir: string
  /** dir "" keeps nothing (like Bench("")). METSCODE_NO_CACHE=1 turns the default cache off. */
  constructor(
    dir?: string,
    private ttlMs = DAY,
  ) {
    this.dir = dir ?? (process.env.METSCODE_NO_CACHE === "1" ? "" : CACHE_DIR)
  }

  /** Same model, same conversation, same settings: same key. Abort signals and headers don't count. */
  key(modelId: string, options: Record<string, unknown>): string {
    const { abortSignal: _a, headers: _h, ...rest } = options as any
    return createHash("sha256").update(JSON.stringify([modelId, rest])).digest("hex")
  }

  get<T>(key: string): T | undefined {
    if (!this.dir) return
    const file = path.join(this.dir, key + ".json")
    try {
      if (Date.now() - statSync(file).mtimeMs > this.ttlMs) return void rmSync(file, { force: true })
      const value = JSON.parse(readFileSync(file, "utf8"), revive) as T
      this.hits++
      return value
    } catch {}
  }

  set(key: string, value: unknown) {
    if (!this.dir) return
    try {
      mkdirSync(this.dir, { recursive: true })
      writeFileSync(path.join(this.dir, key + ".json"), JSON.stringify(value))
    } catch {}
  }

  /** Drop expired answers; returns how many are left. */
  prune(): number {
    if (!this.dir) return 0
    let left = 0
    try {
      for (const f of readdirSync(this.dir)) {
        const file = path.join(this.dir, f)
        if (Date.now() - statSync(file).mtimeMs > this.ttlMs) rmSync(file, { force: true })
        else left++
      }
    } catch {}
    return left
  }
}

/** Dates went in as strings; bring them back. */
function revive(k: string, v: unknown) {
  return k === "timestamp" && typeof v === "string" ? new Date(v) : v
}

/** Kept only when the answer is finished text with no tool calls. */
export function cacheable(parts: { type: string; finishReason?: unknown }[]): boolean {
  if (parts.some((p) => p.type === "tool-call" || p.type === "tool-input-start" || p.type === "error")) return false
  const finish = parts.find((p) => p.type === "finish")?.finishReason as any
  const reason = typeof finish === "string" ? finish : finish?.unified ?? finish?.raw
  return reason === "stop"
}
