// Metscode routing preload. Loaded into every Metscode process (BUN_OPTIONS=--preload) so ALL model
// traffic, built-in providers and pooled hosts alike, follows one switch:
//   off | cloudflare (your AI Gateway) | worker (your Workers proxy) | proxy (WARP local proxy or any HTTP proxy)
// Settings come from $METSCODE_ROUTE_FILE (written by `metscode route ...`).
// This routes YOUR traffic through YOUR Cloudflare account. It does not rotate IPs or spread one user over many identities.
import { readFileSync, statSync } from "node:fs"
import { registerProviders } from "./providers.ts"
import { record } from "./usage.ts"

export interface RouteSettings {
  mode: "off" | "cloudflare" | "worker" | "proxy"
  cloudflare?: {
    accountId: string
    gateway: string
    /** Gateway auth token (cf-aig-authorization), for authenticated gateways. */
    token?: string
    /** Extra host -> gateway slug mappings, e.g. {"api.together.xyz": "custom-together"} for AI Gateway custom providers. */
    custom?: Record<string, string>
    /** Hosts not supported by AI Gateway: "direct" (default) or "worker"/"proxy" fallback. */
    fallback?: "direct" | "worker" | "proxy"
  }
  worker?: { url: string; token?: string }
  proxy?: { url: string }
}

/**
 * Cloudflare AI Gateway provider endpoints. Each entry: upstream prefix -> gateway slug (+ path kept after the prefix).
 * Source: developers.cloudflare.com/ai-gateway/usage/providers/* ("replace <prefix> with .../{slug}").
 */
export const CLOUDFLARE_GATEWAY: { prefix: string; slug: string }[] = [
  { prefix: "https://api.openai.com/v1", slug: "openai" },
  { prefix: "https://api.anthropic.com", slug: "anthropic" },
  { prefix: "https://api.deepseek.com", slug: "deepseek" },
  { prefix: "https://api.groq.com/openai/v1", slug: "groq" },
  { prefix: "https://openrouter.ai/api/v1", slug: "openrouter" },
  { prefix: "https://api.mistral.ai", slug: "mistral" },
  { prefix: "https://generativelanguage.googleapis.com", slug: "google-ai-studio" },
  { prefix: "https://api.x.ai", slug: "grok" },
  { prefix: "https://api.cerebras.ai/v1", slug: "cerebras" },
  { prefix: "https://api.perplexity.ai", slug: "perplexity-ai" },
  { prefix: "https://api.cohere.ai", slug: "cohere" },
  { prefix: "https://api-inference.huggingface.co", slug: "huggingface" },
  { prefix: "https://api.replicate.com/v1", slug: "replicate" },
]

/** Hosts that count as model traffic for worker/proxy routing (local and loopback traffic is never routed). */
export const MODEL_HOST = /(^|\.)(openai\.com|anthropic\.com|deepseek\.com|groq\.com|openrouter\.ai|mistral\.ai|googleapis\.com|x\.ai|cerebras\.ai|perplexity\.ai|cohere\.ai|huggingface\.co|replicate\.com|together\.xyz|fireworks\.ai|deepinfra\.com|siliconflow\.(com|cn)|novita\.ai|requesty\.ai|vercel\.sh|aliyuncs\.com|atlascloud\.ai|chutes\.ai|hyperbolic\.xyz|nebius\.com|sambanova\.ai|moonshot\.(ai|cn)|bigmodel\.cn|z\.ai|minimax\.(io|chat)|opencode\.ai|baseten\.co|nvidia\.com|lambda\.ai|inference\.net|featherless\.ai|kluster\.ai|parasail\.io|ai21\.com|upstage\.ai|github\.ai|githubcopilot\.com|azure\.com|cloudflare\.com|volces\.com|scaleway\.ai|ovh\.net|llmgateway\.io)$/i

export function loadRoute(): RouteSettings {
  const file = process.env.METSCODE_ROUTE_FILE
  if (!file) return { mode: "off" }
  try {
    return JSON.parse(readFileSync(file, "utf8")) as RouteSettings
  } catch {
    return { mode: "off" }
  }
}

// The background server lives on across "metscode route" changes, so re-read the file when it changes.
let cached: { mtime: number; settings: RouteSettings } | undefined
export function currentRoute(): RouteSettings {
  const file = process.env.METSCODE_ROUTE_FILE
  if (!file) return { mode: "off" }
  let mtime = 0
  try {
    mtime = statSync(file).mtimeMs
  } catch {
    return { mode: "off" }
  }
  if (!cached || cached.mtime !== mtime) cached = { mtime, settings: loadRoute() }
  return cached.settings
}

function isLocal(url: URL) {
  return /^(localhost|127\.|0\.0\.0\.0|\[::1\]|::1)/.test(url.hostname) || url.hostname.endsWith(".local")
}

/** Rewrite one request URL for the active route. Returns undefined when it should go direct. */
export function rewrite(settings: RouteSettings, input: string): { url: string; headers: Record<string, string>; proxy?: string } | undefined {
  let url: URL
  try {
    url = new URL(input)
  } catch {
    return undefined
  }
  if (isLocal(url) || settings.mode === "off") return undefined
  if (url.hostname === "gateway.ai.cloudflare.com") return undefined
  const isModel = MODEL_HOST.test(url.hostname)
  const viaWorker = (w = settings.worker) =>
    w && isModel
      ? {
          url: `${w.url.replace(/\/$/, "")}/${url.host}${url.pathname}${url.search}`,
          headers: w.token ? { "x-metscode-token": w.token } : {},
        }
      : undefined
  const viaProxy = (p = settings.proxy) => (p ? { url: input, headers: {}, proxy: p.url } : undefined)

  if (settings.mode === "cloudflare" && settings.cloudflare) {
    const cf = settings.cloudflare
    const base = `https://gateway.ai.cloudflare.com/v1/${cf.accountId}/${cf.gateway}`
    const headers: Record<string, string> = cf.token ? { "cf-aig-authorization": `Bearer ${cf.token}` } : {}
    const plain = `${url.origin}${url.pathname}`
    for (const entry of CLOUDFLARE_GATEWAY) {
      if (plain === entry.prefix || plain.startsWith(entry.prefix + "/")) {
        return { url: `${base}/${entry.slug}${plain.slice(entry.prefix.length)}${url.search}`, headers }
      }
    }
    const custom = cf.custom?.[url.host]
    if (custom) return { url: `${base}/${custom}${url.pathname}${url.search}`, headers }
    if (cf.fallback === "worker") return viaWorker()
    if (cf.fallback === "proxy") return isModel ? viaProxy() : undefined
    return undefined
  }
  if (settings.mode === "worker") return viaWorker()
  if (settings.mode === "proxy") return viaProxy()
  return undefined
}

export function install(fixed?: RouteSettings) {
  if ((globalThis as any).__metscodeRoute) return
  if (!fixed && !process.env.METSCODE_ROUTE_FILE) return
  ;(globalThis as any).__metscodeRoute = true
  const original = globalThis.fetch.bind(globalThis)
  const routed = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
    const target = rewrite(fixed ?? currentRoute(), href)
    const track = (res: Response) => {
      try {
        const host = new URL(href).host
        if (MODEL_HOST.test(new URL(href).hostname) || process.env.METSCODE_TRACK_ALL === "1") record(host, res.headers, res.status)
      } catch {}
      return res
    }
    if (!target) return original(input as any, init).then(track)
    const request = input instanceof Request ? input : undefined
    const headers = new Headers(init?.headers ?? request?.headers)
    for (const [key, value] of Object.entries(target.headers)) headers.set(key, value)
    if (process.env.METSCODE_ROUTE_DEBUG === "1") process.stderr.write(`[metscode-route] ${href} -> ${target.url}${target.proxy ? ` via ${target.proxy}` : ""}\n`)
    const next: RequestInit & { proxy?: string } = {
      method: init?.method ?? request?.method,
      body: init?.body ?? (request ? await request.clone().arrayBuffer() : undefined),
      signal: init?.signal ?? request?.signal,
      ...init,
      headers,
    }
    if (target.proxy) next.proxy = target.proxy
    return original(target.url, next).then(track)
  }) as typeof fetch
  Object.assign(routed, original)
  globalThis.fetch = routed
}

install()
registerProviders()
