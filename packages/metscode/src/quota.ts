// Read a host's rate-limit headers and work out how long to leave it alone.
// Metscode never sends more than a host allows: when a host says it's out (429, or 0 requests left),
// the pool skips it until the host's own reset time and uses your next account or model instead.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"

/** "1m30s", "12s", "250ms", "2h", "6m0.5s", "30" (seconds) -> milliseconds. */
export function parseDuration(value: string | null | undefined): number | undefined {
  if (value === null || value === undefined) return undefined
  const v = value.trim()
  if (v === "") return undefined
  if (/^\d+(\.\d+)?$/.test(v)) {
    const n = Number(v)
    // Large numbers are a Unix time (seconds or milliseconds), not a wait.
    if (n > 1e12) return Math.max(0, n - Date.now())
    if (n > 1e9) return Math.max(0, n * 1000 - Date.now())
    return n * 1000
  }
  let total = 0
  let matched = false
  for (const m of v.matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s|d)/g)) {
    matched = true
    const n = Number(m[1])
    total += m[2] === "ms" ? n : m[2] === "s" ? n * 1000 : m[2] === "m" ? n * 60_000 : m[2] === "h" ? n * 3_600_000 : n * 86_400_000
  }
  if (matched) return total
  const date = Date.parse(v) // HTTP date or ISO time
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now())
}

const header = (h: Headers, ...names: string[]) => {
  for (const n of names) {
    const v = h.get(n)
    if (v !== null && v !== "") return v
  }
  return undefined
}

export interface QuotaReading {
  /** Requests left in the host's current window, if it says. */
  left?: number
  limit?: number
  /** Milliseconds until the host lets you in again, when it says you're out. */
  waitMs?: number
}

/** What the headers say about this host right now. */
export function readQuota(h: Headers, status: number): QuotaReading {
  const out: QuotaReading = {}
  const day = header(h, "x-ratelimit-remaining-requests-day")
  const left = header(h, "x-ratelimit-remaining-requests", "x-ratelimit-remaining", "ratelimit-remaining", "anthropic-ratelimit-requests-remaining")
  const limit = header(h, "x-ratelimit-limit-requests", "x-ratelimit-limit", "ratelimit-limit", "anthropic-ratelimit-requests-limit")
  if (left !== undefined && !Number.isNaN(Number(left))) out.left = Number(left)
  if (limit !== undefined && !Number.isNaN(Number(limit))) out.limit = Number(limit)
  const tokensLeft = header(h, "x-ratelimit-remaining-tokens", "anthropic-ratelimit-tokens-remaining")
  const dayOut = day !== undefined && Number(day) <= 0
  const reqOut = out.left !== undefined && out.left <= 0
  const tokOut = tokensLeft !== undefined && Number(tokensLeft) <= 0
  if (status === 429 || dayOut || reqOut || tokOut) {
    out.waitMs =
      parseDuration(header(h, "retry-after-ms") ? `${header(h, "retry-after-ms")}ms` : undefined) ??
      parseDuration(header(h, "retry-after")) ??
      (dayOut ? parseDuration(header(h, "x-ratelimit-reset-requests-day")) : undefined) ??
      (tokOut && !reqOut ? parseDuration(header(h, "x-ratelimit-reset-tokens")) : undefined) ??
      parseDuration(header(h, "x-ratelimit-reset-requests", "x-ratelimit-reset", "ratelimit-reset", "anthropic-ratelimit-requests-reset"))
  }
  return out
}

/** Benched hosts, shared by every Metscode process so a run doesn't retry a host that's out. */
export const BENCH_FILE = path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"), "metscode", "bench.json")
const MAX_WAIT = 24 * 3_600_000

export class Bench {
  private until = new Map<string, number>()
  private left = new Map<string, number>()
  /** How fast each host answers (ms to the first byte, smoothed), shared across runs. */
  private ms = new Map<string, number>()
  private timer: ReturnType<typeof setTimeout> | undefined
  private hooked = false

  constructor(private file: string | undefined = BENCH_FILE) {
    if (!file) return
    try {
      const saved = JSON.parse(readFileSync(file, "utf8")) as Record<string, number>
      const now = Date.now()
      for (const [k, t] of Object.entries(saved)) if (t > now) this.until.set(k, t)
    } catch {}
    try {
      for (const [k, v] of Object.entries(JSON.parse(readFileSync(this.speedFile(), "utf8")) as Record<string, number>)) this.ms.set(k, v)
    } catch {}
  }

  private speedFile() {
    return path.join(path.dirname(this.file!), "speed.json")
  }

  /** Smoothed time to first byte for a host, if it has answered before. */
  speed(key: string) {
    return this.ms.get(key)
  }

  timed(key: string, ms: number) {
    const old = this.ms.get(key)
    this.ms.set(key, Math.round(old === undefined ? ms : old * 0.7 + ms * 0.3))
    this.save()
  }

  get(key: string) {
    return this.until.get(key) ?? 0
  }

  set(key: string, until: number) {
    this.until.set(key, Math.min(until, Date.now() + MAX_WAIT))
    this.save()
  }

  /** Requests the host said were left, for ordering by most room left. */
  remaining(key: string) {
    return this.left.get(key)
  }

  observe(key: string, reading: QuotaReading, fallbackMs: number) {
    if (reading.left !== undefined) this.left.set(key, reading.limit ? reading.left / reading.limit : reading.left)
    if (reading.waitMs !== undefined || reading.left === 0) this.set(key, Date.now() + (reading.waitMs ?? fallbackMs))
  }

  private save() {
    if (!this.file || this.timer) return
    this.timer = setTimeout(() => this.flush(), 200)
    ;(this.timer as any).unref?.()
    if (!this.hooked) {
      this.hooked = true
      process.once("exit", () => this.flush())
    }
  }

  flush() {
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
    if (!this.file) return
    const now = Date.now()
    let saved: Record<string, number> = {}
    try {
      saved = JSON.parse(readFileSync(this.file, "utf8"))
    } catch {}
    for (const [k, t] of this.until) if (t > (saved[k] ?? 0)) saved[k] = t
    for (const [k, t] of Object.entries(saved)) if (t <= now) delete saved[k]
    try {
      mkdirSync(path.dirname(this.file), { recursive: true })
      writeFileSync(this.file, JSON.stringify(saved))
    } catch {}
    if (this.ms.size) {
      let speeds: Record<string, number> = {}
      try {
        speeds = JSON.parse(readFileSync(this.speedFile(), "utf8"))
      } catch {}
      for (const [k, v] of this.ms) speeds[k] = v
      try {
        writeFileSync(this.speedFile(), JSON.stringify(speeds))
      } catch {}
    }
  }

  /** Hosts still benched, with when they come back. */
  list() {
    const now = Date.now()
    return [...this.until].filter(([, t]) => t > now).map(([key, t]) => ({ key, back: t }))
  }
}
