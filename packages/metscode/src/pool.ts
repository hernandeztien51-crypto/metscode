// Metscode pooled provider: one model entry backed by many OpenAI-compatible hosts.
// It tries hosts in order (or round-robin), skips hosts with no API key, and fails over
// on rate limits, server errors and network errors. Effort levels are translated per host.
import { createOpenAICompatible } from "@ai-sdk/openai-compatible"
import { setupError } from "./agent-model.ts"
import { Bench, readQuota } from "./quota.ts"
import { AnswerCache, cacheable } from "./cache.ts"
import type {
  LanguageModelV3,
  LanguageModelV3CallOptions,
  LanguageModelV3StreamPart,
} from "@ai-sdk/provider"

export type EffortStyle = "reasoning_effort" | "openrouter" | "thinking" | "none"

export interface PoolHost {
  /** Short id, e.g. "deepseek", "openrouter". */
  id: string
  name?: string
  baseURL: string
  /** Model id on this host. */
  model: string
  /** Literal key (prefer apiKeyEnv). */
  apiKey?: string
  /** Env var(s) that hold the key; the first one set is used. */
  apiKeyEnv?: string | string[]
  headers?: Record<string, string>
  /** How this host spells reasoning effort. Default reasoning_effort. */
  effortStyle?: EffortStyle
  /** Set false to skip this host. */
  enabled?: boolean
  /** Hosts that need no key (local servers). */
  keyless?: boolean
  /** Key to send when you have none, for a host's own documented no-account tier. */
  publicKey?: string
  /** Which pool model this host came from (set by the pool); hosts of one model are reordered fastest first. */
  group?: string
  /** The host documents use with no key at all (its own lower rate limit); your key is used when set. */
  anonymous?: boolean
}

export interface PoolSettings {
  name?: string
  /** failover: in order. round-robin: spread. most-left: the host with the most quota left first. */
  strategy?: "failover" | "round-robin" | "most-left"
  /** Model id -> hosts. A plain `hosts` array applies to every model id. */
  hosts?: PoolHost[]
  models?: Record<string, PoolHost[]>
  /** Milliseconds to keep a host benched after it fails. Default 60000. */
  cooldownMs?: number
  /** Model id -> other model ids to fall through to when every host of this one is out. */
  fallback?: Record<string, string[]>
  /** Within one model's hosts, try the fastest first (untried hosts get one turn to be measured). Default true. */
  fastestFirst?: boolean
  /** Model ids whose hosts serve different models on purpose, so their order is a quality order. */
  keepOrder?: string[]
  /** Reuse the answer to an identical request (finished text only, kept a day). Default true. */
  cache?: boolean
  /** Log which host served each request to stderr when METSCODE_POOL_DEBUG=1. */
  debug?: boolean
}

const RETRYABLE = new Set([408, 409, 425, 429, 500, 502, 503, 504, 520, 522, 524, 529])

function keyFor(host: PoolHost): string | undefined {
  if (host.apiKey) return host.apiKey
  const own = ownKey(host)
  return own ?? host.publicKey
}

function ownKey(host: PoolHost): string | undefined {
  const envs = host.apiKeyEnv === undefined ? [] : Array.isArray(host.apiKeyEnv) ? host.apiKeyEnv : [host.apiKeyEnv]
  for (const env of envs) {
    const value = process.env[env]
    if (value) return value
  }
  return undefined
}

function isRetryable(error: unknown): boolean {
  const e = error as { statusCode?: number; isRetryable?: boolean; name?: string; cause?: unknown }
  if (typeof e?.statusCode === "number") return RETRYABLE.has(e.statusCode) || e.statusCode === 401 || e.statusCode === 402 || e.statusCode === 403 || e.statusCode === 404
  if (e?.isRetryable) return true
  // fetch / socket errors
  return true
}

function effortFrom(options: LanguageModelV3CallOptions): string | undefined {
  const all = Object.values(options.providerOptions ?? {}) as Record<string, unknown>[]
  for (const entry of all) {
    const value = entry?.reasoningEffort ?? entry?.effort
    if (typeof value === "string") return value
  }
  return undefined
}

/** Fetch wrapper that writes the effort level into the request body in the host's dialect. */
function effortFetch(style: EffortStyle, effort: () => string | undefined): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const level = effort()
    if (!level || style === "none" || !init?.body || typeof init.body !== "string") return fetch(input, init)
    try {
      const body = JSON.parse(init.body)
      delete body.reasoning_effort
      if (level === "none" || level === "off") {
        if (style === "thinking") body.thinking = { type: "disabled" }
        if (style === "openrouter") body.reasoning = { enabled: false }
      } else if (style === "openrouter") body.reasoning = { effort: level === "max" ? "high" : level }
      else if (style === "thinking") {
        body.thinking = { type: "enabled" }
        body.reasoning_effort = level
      } else body.reasoning_effort = level
      return fetch(input, { ...init, body: JSON.stringify(body) })
    } catch {
      return fetch(input, init)
    }
  }) as typeof fetch
}

class PoolModel implements LanguageModelV3 {
  readonly specificationVersion = "v3" as const
  readonly provider: string
  readonly supportedUrls = {}
  private cursor = 0
  private current: string | undefined

  constructor(
    readonly modelId: string,
    private readonly hosts: PoolHost[],
    private readonly settings: PoolSettings,
    private readonly bench: Bench,
    private readonly answers: AnswerCache = new AnswerCache(""),
  ) {
    this.provider = settings.name ?? "metscode-pool"
  }

  private order(): PoolHost[] {
    const usable = this.hosts.filter((h) => h.enabled !== false && (h.keyless || h.anonymous || keyFor(h)))
    if (usable.length === 0) {
      const wanted = this.hosts.map((h) => (Array.isArray(h.apiKeyEnv) ? h.apiKeyEnv[0] : h.apiKeyEnv) ?? h.id).join(", ")
      throw setupError(`Metscode pool "${this.modelId}": no host has an API key. Set one of: ${wanted}`)
    }
    const now = Date.now()
    const key = (h: PoolHost) => `${h.id}|${h.model}`
    let fresh = usable.filter((h) => this.bench.get(key(h)) <= now)
    // Hosts that said they're out go last, soonest back first, and only if nothing else is left.
    const benched = usable.filter((h) => this.bench.get(key(h)) > now).sort((a, b) => this.bench.get(key(a)) - this.bench.get(key(b)))
    if (this.settings.strategy === "most-left") {
      const room = (h: PoolHost) => this.bench.remaining(key(h)) ?? 0.5
      fresh = fresh.map((h, i) => ({ h, i })).sort((a, b) => room(b.h) - room(a.h) || a.i - b.i).map((x) => x.h)
    }
    if (this.settings.fastestFirst !== false && this.settings.strategy !== "most-left") fresh = this.fastest(fresh, key)
    let list = [...fresh, ...benched]
    if (this.settings.strategy === "round-robin" && fresh.length > 1) {
      const start = this.cursor++ % fresh.length
      list = [...fresh.slice(start), ...fresh.slice(0, start), ...benched]
    }
    return list
  }

  /** Reorder each run of same-model hosts by measured speed; untried hosts first so each gets measured once. */
  private fastest(hosts: PoolHost[], key: (h: PoolHost) => string): PoolHost[] {
    const keep = new Set(this.settings.keepOrder ?? ["free-mix"])
    const out: PoolHost[] = []
    let run: PoolHost[] = []
    const flush = () => {
      if (run.length > 1 && !keep.has(run[0].group ?? "")) {
        const score = (h: PoolHost) => this.bench.speed(key(h)) ?? -1
        run = run.map((h, i) => ({ h, i })).sort((a, b) => score(a.h) - score(b.h) || a.i - b.i).map((x) => x.h)
      }
      out.push(...run)
      run = []
    }
    for (const h of hosts) {
      if (run.length && run[0].group !== h.group) flush()
      run.push(h)
    }
    flush()
    return out
  }

  private inner(host: PoolHost, options: LanguageModelV3CallOptions): { model: LanguageModelV3; call: LanguageModelV3CallOptions } {
    const level = effortFrom(options)
    const provider = createOpenAICompatible({
      name: host.id,
      baseURL: host.baseURL,
      apiKey: keyFor(host) ?? "none",
      headers: host.headers,
      includeUsage: true,
      fetch: this.watch(host, anonymousFetch(host, effortFetch(host.effortStyle ?? "reasoning_effort", () => level))),
    })
    // Drop effort keys from provider options; the fetch wrapper writes them per host.
    const passthrough: Record<string, Record<string, unknown>> = {}
    for (const value of Object.values(options.providerOptions ?? {}) as Record<string, unknown>[]) {
      const { reasoningEffort: _a, effort: _b, ...rest } = value ?? {}
      Object.assign((passthrough[host.id] ??= {}), rest)
    }
    return { model: provider.chatModel(host.model), call: { ...options, providerOptions: passthrough as any } }
  }

  /** Read each answer's rate-limit headers, so a host that's out is skipped until its own reset. */
  private watch(host: PoolHost, inner: typeof fetch): typeof fetch {
    return (async (input: RequestInfo | URL, init?: RequestInit) => {
      const started = Date.now()
      const res = await inner(input, init)
      if (res.ok) this.bench.timed(`${host.id}|${host.model}`, Date.now() - started)
      this.bench.observe(`${host.id}|${host.model}`, readQuota(res.headers, res.status), this.settings.cooldownMs ?? 60_000)
      return res
    }) as typeof fetch
  }

  private note(host: PoolHost, outcome: string) {
    if (this.settings.debug || process.env.METSCODE_POOL_DEBUG === "1")
      process.stderr.write(`[metscode-pool] ${this.modelId} -> ${host.id} (${host.model}): ${outcome}\n`)
  }

  private fail(host: PoolHost, error: unknown) {
    const key = `${host.id}|${host.model}`
    const status = (error as { statusCode?: number })?.statusCode
    // A wrong key or model won't fix itself in a minute; a host's own reset time (set by watch) wins.
    const wait = status === 401 || status === 403 || status === 404 ? 15 * 60_000 : (this.settings.cooldownMs ?? 60_000)
    if (this.bench.get(key) < Date.now() + wait) this.bench.set(key, Date.now() + wait)
    this.note(host, `failed: ${(error as Error)?.message ?? String(error)}`)
  }

  private cacheKey(options: LanguageModelV3CallOptions) {
    if (this.settings.cache === false) return undefined
    const route = this.hosts.map((h) => `${h.id}:${h.model}`).join(",")
    return this.answers.key(`${this.modelId}|${route}`, options as any)
  }

  async doGenerate(options: LanguageModelV3CallOptions) {
    const cacheKey = this.cacheKey(options)
    const saved = cacheKey ? this.answers.get<any>(cacheKey) : undefined
    if (saved?.content) {
      this.note({ id: "cache", model: this.modelId } as PoolHost, "answered from cache")
      return { ...saved, warnings: [], providerMetadata: { ...saved.providerMetadata, metscodePool: { host: "cache" } } }
    }
    const errors: string[] = []
    for (const listed of this.order()) {
      let host = listed
      try {
        host = await resolveLocal(listed)
        const { model, call } = this.inner(host, options)
        const result = await model.doGenerate(call)
        this.current = host.id
        this.note(host, "ok")
        if (cacheKey && cacheable([...result.content, { type: "finish", finishReason: result.finishReason }]))
          this.answers.set(cacheKey, { content: result.content, finishReason: result.finishReason, usage: result.usage, providerMetadata: result.providerMetadata })
        return { ...result, providerMetadata: { ...result.providerMetadata, metscodePool: { host: host.id } } }
      } catch (error) {
        errors.push(`${host.id}: ${(error as Error)?.message}`)
        this.fail(host, error)
        if (!isRetryable(error) || options.abortSignal?.aborted) throw error
      }
    }
    throw new Error(`All pool hosts failed for ${this.modelId}: ${errors.join("; ")}`)
  }

  async doStream(options: LanguageModelV3CallOptions) {
    const cacheKey = this.cacheKey(options)
    const saved = cacheKey ? this.answers.get<LanguageModelV3StreamPart[]>(cacheKey) : undefined
    if (Array.isArray(saved) && saved.length) {
      this.note({ id: "cache", model: this.modelId } as PoolHost, "answered from cache")
      return {
        stream: new ReadableStream<LanguageModelV3StreamPart>({
          start(controller) {
            for (const part of saved) controller.enqueue(part)
            controller.close()
          },
        }),
      }
    }
    const errors: string[] = []
    for (const listed of this.order()) {
      let host = listed
      try {
        host = await resolveLocal(listed)
        const { model, call } = this.inner(host, options)
        const result = await model.doStream(call)
        // Peek the first part so an error event before any output still fails over.
        const reader = result.stream.getReader()
        const first = await reader.read()
        if (!first.done && first.value.type === "error") throw (first.value as { error: unknown }).error
        this.current = host.id
        this.note(host, "ok")
        const parts: LanguageModelV3StreamPart[] = []
        const answers = this.answers
        const keep = (part: LanguageModelV3StreamPart) => {
          if (cacheKey && part.type !== "raw") parts.push(part)
        }
        const done = () => {
          if (cacheKey && cacheable(parts as any)) answers.set(cacheKey, parts)
        }
        const stream = new ReadableStream<LanguageModelV3StreamPart>({
          start(controller) {
            if (!first.done) {
              keep(first.value)
              controller.enqueue(first.value)
            } else {
              done()
              controller.close()
            }
          },
          async pull(controller) {
            const next = await reader.read()
            if (next.done) {
              done()
              controller.close()
            } else {
              keep(next.value)
              controller.enqueue(next.value)
            }
          },
          cancel(reason) {
            return reader.cancel(reason)
          },
        })
        return { ...result, stream }
      } catch (error) {
        errors.push(`${host.id}: ${(error as Error)?.message}`)
        this.fail(host, error)
        if (!isRetryable(error) || options.abortSignal?.aborted) throw error
      }
    }
    throw new Error(`All pool hosts failed for ${this.modelId}: ${errors.join("; ")}`)
  }
}

/** With no key, send no Authorization header at all (a host's documented anonymous tier). */
function anonymousFetch(host: PoolHost, inner: typeof fetch): typeof fetch {
  if (!host.anonymous || keyFor(host)) return inner
  return ((input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers)
    headers.delete("authorization")
    return inner(input, { ...init, headers })
  }) as typeof fetch
}

const localPicks = new Map<string, Promise<string>>()

/** Pick the model to use on a local server: the largest chat model it has (Ollama), else the first it lists. */
export async function pickLocalModel(baseURL: string, timeoutMs = 1500): Promise<string> {
  const root = baseURL.replace(/\/v1\/?$/, "")
  const get = async (url: string) => {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) throw new Error(`${url} answered ${res.status}`)
    return res.json() as Promise<any>
  }
  const chat = (name: string) => !/embed|rerank|whisper|tts|guard|clip|bge|nomic/i.test(name)
  try {
    const tags = await get(`${root}/api/tags`)
    const models = ((tags?.models ?? []) as { name: string; size?: number }[]).filter((m) => chat(m.name))
    if (models.length) return models.sort((a, b) => (b.size ?? 0) - (a.size ?? 0))[0].name
  } catch {}
  const list = await get(`${baseURL.replace(/\/$/, "")}/models`).catch((error) => {
    throw Object.assign(new Error(`no local model server at ${baseURL}: ${(error as Error)?.message}`), { statusCode: 503 })
  })
  const first = ((list?.data ?? []) as { id: string }[]).map((m) => m.id).find(chat)
  if (!first) throw Object.assign(new Error(`${baseURL} has no chat models installed`), { statusCode: 503 })
  return first
}

/** A local host whose model is "auto" uses whatever you have installed. */
async function resolveLocal(host: PoolHost): Promise<PoolHost> {
  if (host.model !== "auto" || !host.keyless) return host
  let pick = localPicks.get(host.baseURL)
  if (!pick) {
    pick = pickLocalModel(host.baseURL)
    localPicks.set(host.baseURL, pick)
    pick.catch(() => localPicks.delete(host.baseURL))
  }
  return { ...host, model: await pick }
}

export function createMetsPool(settings: PoolSettings = {}, bench = new Bench(process.env.METSCODE_BENCH_FILE ?? undefined), answers = new AnswerCache()) {
  const cache = new Map<string, PoolModel>()
  const own = (modelId: string) => settings.models?.[modelId] ?? settings.hosts ?? []
  /** This model's hosts, then each fallback model's hosts, without repeats or loops. */
  const hostsFor = (modelId: string, seen = new Set<string>()): PoolHost[] => {
    if (seen.has(modelId)) return []
    seen.add(modelId)
    const out = own(modelId).map((h) => ({ ...h, group: h.group ?? modelId }))
    for (const next of settings.fallback?.[modelId] ?? []) out.push(...hostsFor(next, seen))
    const keys = new Set<string>()
    return out.filter((h) => !keys.has(`${h.id}|${h.model}`) && keys.add(`${h.id}|${h.model}`))
  }
  const languageModel = (modelId: string) => {
    let model = cache.get(modelId)
    if (!model) {
      const hosts = hostsFor(modelId)
      if (hosts.length === 0) throw new Error(`Metscode pool has no hosts for model "${modelId}"`)
      model = new PoolModel(modelId, hosts, settings, bench, answers)
      cache.set(modelId, model)
    }
    return model
  }
  const provider = (modelId: string) => languageModel(modelId)
  provider.languageModel = languageModel
  provider.chat = languageModel
  provider.specificationVersion = "v3"
  provider.textEmbeddingModel = () => {
    throw new Error("metscode-pool has no embedding models")
  }
  provider.imageModel = () => {
    throw new Error("metscode-pool has no image models")
  }
  return provider
}
