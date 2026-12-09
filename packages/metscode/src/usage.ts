// Per-host usage and remaining quota, read from the rate-limit headers each host sends back.
// Every model request in a Metscode process passes through the routing fetch wrapper, which calls record().
// Nothing is sent anywhere: it is a small JSON file in Metscode's data folder.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"

export interface HostUsage {
  day: string
  requests: number
  limited: number
  errors: number
  last: number
  /** Latest rate-limit headers, lower-cased. */
  headers: Record<string, string>
}

export const USAGE_FILE = path.join(
  process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"),
  "metscode",
  "usage.json",
)

const today = () => new Date().toISOString().slice(0, 10)
const QUOTA = /ratelimit|rate-limit|quota|retry-after|x-request-limit|credits/i

export function readUsage(file = USAGE_FILE): Record<string, HostUsage> {
  try {
    return JSON.parse(readFileSync(file, "utf8"))
  } catch {
    return {}
  }
}

let pending: Record<string, HostUsage> | undefined
let timer: ReturnType<typeof setTimeout> | undefined

function flush() {
  timer = undefined
  if (!pending) return
  const merged = { ...readUsage(), ...pending }
  pending = undefined
  try {
    mkdirSync(path.dirname(USAGE_FILE), { recursive: true })
    writeFileSync(USAGE_FILE, JSON.stringify(merged, null, 1))
  } catch {}
}

export function record(host: string, headers: Headers, status: number) {
  pending ??= readUsage()
  const day = today()
  const prev = pending[host]
  const entry: HostUsage = prev && prev.day === day ? prev : { day, requests: 0, limited: 0, errors: 0, last: 0, headers: {} }
  entry.requests++
  if (status === 429) entry.limited++
  else if (status >= 500) entry.errors++
  entry.last = Date.now()
  const quota: Record<string, string> = {}
  headers.forEach((value, key) => {
    if (QUOTA.test(key)) quota[key.toLowerCase()] = value
  })
  if (Object.keys(quota).length) entry.headers = quota
  pending[host] = entry
  timer ??= setTimeout(flush, 500)
  ;(timer as any).unref?.()
  if (!hooked) {
    hooked = true
    process.once("beforeExit", flush)
    process.once("exit", flush)
  }
}
let hooked = false

/** Turn whatever rate-limit headers a host sent into "remaining / limit" lines. */
export function summarize(h: Record<string, string>): string[] {
  const out: string[] = []
  const pair = (label: string, rem?: string, lim?: string, reset?: string) => {
    if (rem === undefined && lim === undefined) return
    out.push(`${label} ${rem ?? "?"}${lim ? ` of ${lim}` : ""} left${reset ? `, resets in ${reset}` : ""}`)
  }
  pair("requests", h["x-ratelimit-remaining-requests"] ?? h["x-ratelimit-remaining"] ?? h["ratelimit-remaining"], h["x-ratelimit-limit-requests"] ?? h["x-ratelimit-limit"] ?? h["ratelimit-limit"], h["x-ratelimit-reset-requests"] ?? h["x-ratelimit-reset"] ?? h["ratelimit-reset"])
  pair("requests today", h["x-ratelimit-remaining-requests-day"], h["x-ratelimit-limit-requests-day"], h["x-ratelimit-reset-requests-day"])
  pair("tokens", h["x-ratelimit-remaining-tokens"], h["x-ratelimit-limit-tokens"], h["x-ratelimit-reset-tokens"])
  pair("tokens this minute", h["x-ratelimit-remaining-tokens-minute"], h["x-ratelimit-limit-tokens-minute"], h["x-ratelimit-reset-tokens-minute"])
  pair("requests", h["anthropic-ratelimit-requests-remaining"], h["anthropic-ratelimit-requests-limit"])
  pair("tokens", h["anthropic-ratelimit-tokens-remaining"], h["anthropic-ratelimit-tokens-limit"])
  if (h["retry-after"]) out.push(`asked to wait ${h["retry-after"]}s`)
  return out
}
