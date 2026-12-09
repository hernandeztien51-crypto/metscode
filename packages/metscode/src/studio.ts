// Metscode Studio: make images and videos from prompts, with style presets, camera moves,
// shots chained into a reel, and a gallery. Original design; it works with your own keys for
// image/video hosts, plus Pollinations (third-party, keyless) and local Stable Diffusion WebUI.
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"

export const STUDIO_DIR = process.env.METSCODE_STUDIO_DIR ?? path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"), "metscode", "studio")

export const STYLES: Record<string, string> = {
  none: "",
  cinematic: "cinematic film still, anamorphic lens, shallow depth of field, rich color grade, soft film grain",
  photoreal: "photorealistic, natural light, 35mm photo, sharp detail",
  anime: "anime key visual, clean line art, vivid cel shading, dramatic sky",
  product: "studio product shot, seamless backdrop, softbox lighting, crisp reflections",
  "neon-noir": "neon-lit night scene, rain-slick streets, deep shadows, magenta and cyan glow",
  watercolor: "loose watercolor painting, paper texture, soft bleeding edges",
  clay: "handmade claymation look, visible fingerprints, miniature set, stop-motion lighting",
  isometric: "isometric 3D diorama, tilt-shift, tiny detailed world",
  vintage: "1970s film photo, faded warm tones, light leaks",
}

export const MOVES: Record<string, string> = {
  static: "locked-off static camera",
  "push-in": "slow dolly push-in toward the subject",
  "pull-out": "slow dolly pull-out revealing the scene",
  orbit: "smooth 180-degree orbit around the subject",
  "crane-up": "crane shot rising up and over the scene",
  "crane-down": "crane shot descending to eye level",
  "whip-pan": "fast whip pan to the subject",
  handheld: "handheld camera, subtle natural shake",
  flyover: "aerial drone flyover, gliding forward",
  "dolly-zoom": "dolly zoom, background stretching while the subject stays the same size",
  tracking: "side tracking shot moving alongside the subject",
  "low-rise": "low-angle shot rising slowly to reveal the subject",
  "freeze-orbit": "frozen moment, camera orbiting around a paused instant",
  tilt: "slow tilt up from the ground to the subject",
}

export interface GenRequest {
  kind: "image" | "video"
  prompt: string
  provider?: string
  model?: string
  style?: string
  move?: string
  width?: number
  height?: number
  seconds?: number
  seed?: number
  /** Start image (path or URL) for image-to-video, or a reference for image edits. */
  image?: string
}
export interface GenResult {
  file: string
  provider: string
  model: string
  prompt: string
  kind: "image" | "video"
  ms: number
  created: string
}

const env = (name: string) => process.env[name]
const base = (id: string, fallback: string) => env(`METSCODE_STUDIO_BASE_${id.toUpperCase()}`) ?? fallback
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function fullPrompt(r: GenRequest) {
  return [r.prompt, STYLES[r.style ?? "none"] ?? r.style, r.kind === "video" && r.move ? MOVES[r.move] ?? r.move : ""].filter(Boolean).join(", ")
}

async function asDataURI(image: string) {
  if (/^https?:|^data:/.test(image)) return image
  const bytes = readFileSync(image)
  const type = image.endsWith(".png") ? "image/png" : image.endsWith(".webp") ? "image/webp" : "image/jpeg"
  return `data:${type};base64,${bytes.toString("base64")}`
}

async function download(url: string, headers: Record<string, string> = {}): Promise<Uint8Array> {
  const res = await fetch(url, { headers })
  if (!res.ok) throw new Error(`download failed: ${res.status} ${url}`)
  return new Uint8Array(await res.arrayBuffer())
}

async function json(res: Response) {
  const text = await res.text()
  if (!res.ok) throw new Error(`${res.status}: ${text.slice(0, 300)}`)
  return JSON.parse(text)
}

interface Provider {
  id: string
  name: string
  kinds: ("image" | "video")[]
  needs: string[]
  models: { image?: string; video?: string }
  thirdParty?: boolean
  local?: boolean
  run(r: GenRequest, prompt: string, model: string): Promise<{ bytes: Uint8Array; ext: string }>
}

export const PROVIDERS: Provider[] = [
  {
    id: "pollinations", name: "Pollinations (third-party, keyless)", kinds: ["image"], needs: [], thirdParty: true,
    models: { image: "flux" },
    async run(r, prompt, model) {
      const q = new URLSearchParams({ model, width: String(r.width ?? 1024), height: String(r.height ?? 1024), nologo: "true", ...(r.seed !== undefined ? { seed: String(r.seed) } : {}) })
      return { bytes: await download(`${base("pollinations", "https://image.pollinations.ai")}/prompt/${encodeURIComponent(prompt)}?${q}`), ext: "jpg" }
    },
  },
  {
    id: "sdwebui", name: "Stable Diffusion WebUI / Forge (local)", kinds: ["image"], needs: [], local: true,
    models: { image: "current" },
    async run(r, prompt) {
      const data = await json(await fetch(`${base("sdwebui", "http://127.0.0.1:7860")}/sdapi/v1/txt2img`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt, width: r.width ?? 1024, height: r.height ?? 1024, steps: 25, seed: r.seed ?? -1 }) }))
      return { bytes: Buffer.from(data.images[0], "base64"), ext: "png" }
    },
  },
  {
    id: "openai", name: "OpenAI (images, Sora video)", kinds: ["image", "video"], needs: ["OPENAI_API_KEY"],
    models: { image: "gpt-image-1", video: "sora-2" },
    async run(r, prompt, model) {
      const root = base("openai", "https://api.openai.com/v1")
      const auth = { authorization: `Bearer ${env("OPENAI_API_KEY")}`, "content-type": "application/json" }
      if (r.kind === "image") {
        const data = await json(await fetch(`${root}/images/generations`, { method: "POST", headers: auth, body: JSON.stringify({ model, prompt, size: `${r.width ?? 1024}x${r.height ?? 1024}` }) }))
        return { bytes: Buffer.from(data.data[0].b64_json, "base64"), ext: "png" }
      }
      let job = await json(await fetch(`${root}/videos`, { method: "POST", headers: auth, body: JSON.stringify({ model, prompt, seconds: String(r.seconds ?? 8), size: `${r.width ?? 1280}x${r.height ?? 720}` }) }))
      while (job.status === "queued" || job.status === "in_progress") {
        await sleep(Number(env("METSCODE_STUDIO_POLL_MS") ?? 5000))
        job = await json(await fetch(`${root}/videos/${job.id}`, { headers: auth }))
      }
      if (job.status !== "completed") throw new Error(`video ${job.status}: ${JSON.stringify(job.error ?? {})}`)
      return { bytes: await download(`${root}/videos/${job.id}/content`, auth), ext: "mp4" }
    },
  },
  {
    id: "fal", name: "fal (FLUX, Kling, Wan, Veo and more)", kinds: ["image", "video"], needs: ["FAL_KEY"],
    models: { image: "fal-ai/flux/schnell", video: "fal-ai/kling-video/v2.1/standard/text-to-video" },
    async run(r, prompt, model) {
      const root = base("fal", "https://queue.fal.run")
      const auth = { authorization: `Key ${env("FAL_KEY")}`, "content-type": "application/json" }
      const input: Record<string, unknown> = { prompt, ...(r.seed !== undefined ? { seed: r.seed } : {}) }
      if (r.image) {
        input.image_url = await asDataURI(r.image)
        // A start frame needs the image-to-video version of the model.
        model = model.replace(/text-to-video$/, "image-to-video")
      }
      if (r.kind === "video" && r.seconds) input.duration = String(r.seconds)
      let queued = await json(await fetch(`${root}/${model}`, { method: "POST", headers: auth, body: JSON.stringify(input) }))
      let status = queued
      while (status.status !== "COMPLETED") {
        if (status.status === "FAILED" || status.error) throw new Error(`fal: ${JSON.stringify(status.error ?? status)}`)
        await sleep(Number(env("METSCODE_STUDIO_POLL_MS") ?? 3000))
        status = await json(await fetch(queued.status_url, { headers: auth }))
      }
      const out = await json(await fetch(queued.response_url, { headers: auth }))
      const url = out.video?.url ?? out.images?.[0]?.url ?? out.image?.url
      if (!url) throw new Error(`fal: no output in ${JSON.stringify(out).slice(0, 200)}`)
      return { bytes: await download(url), ext: r.kind === "video" ? "mp4" : url.split("?")[0].split(".").pop() ?? "png" }
    },
  },
  {
    id: "replicate", name: "Replicate (FLUX, Wan, MiniMax and more)", kinds: ["image", "video"], needs: ["REPLICATE_API_TOKEN"],
    models: { image: "black-forest-labs/flux-schnell", video: "minimax/video-01" },
    async run(r, prompt, model) {
      const root = base("replicate", "https://api.replicate.com/v1")
      const auth = { authorization: `Bearer ${env("REPLICATE_API_TOKEN")}`, "content-type": "application/json" }
      const input: Record<string, unknown> = { prompt, ...(r.seed !== undefined ? { seed: r.seed } : {}) }
      if (r.image) input[r.kind === "video" ? "first_frame_image" : "image"] = await asDataURI(r.image)
      let p = await json(await fetch(`${root}/models/${model}/predictions`, { method: "POST", headers: { ...auth, prefer: "wait" }, body: JSON.stringify({ input }) }))
      while (p.status === "starting" || p.status === "processing") {
        await sleep(Number(env("METSCODE_STUDIO_POLL_MS") ?? 3000))
        p = await json(await fetch(p.urls.get, { headers: auth }))
      }
      if (p.status !== "succeeded") throw new Error(`replicate ${p.status}: ${p.error ?? ""}`)
      const url = Array.isArray(p.output) ? p.output[0] : p.output
      return { bytes: await download(url), ext: r.kind === "video" ? "mp4" : String(url).split("?")[0].split(".").pop() ?? "png" }
    },
  },
  {
    id: "together", name: "Together AI (FLUX images)", kinds: ["image"], needs: ["TOGETHER_API_KEY"],
    models: { image: "black-forest-labs/FLUX.1-schnell" },
    async run(r, prompt, model) {
      const data = await json(await fetch(`${base("together", "https://api.together.xyz/v1")}/images/generations`, { method: "POST", headers: { authorization: `Bearer ${env("TOGETHER_API_KEY")}`, "content-type": "application/json" }, body: JSON.stringify({ model, prompt, width: r.width ?? 1024, height: r.height ?? 1024, response_format: "b64_json", ...(r.seed !== undefined ? { seed: r.seed } : {}) }) }))
      return { bytes: Buffer.from(data.data[0].b64_json, "base64"), ext: "png" }
    },
  },
  {
    id: "google", name: "Google Gemini API (Imagen, Veo)", kinds: ["image", "video"], needs: ["GEMINI_API_KEY"],
    models: { image: "imagen-4.0-generate-001", video: "veo-3.0-generate-001" },
    async run(r, prompt, model) {
      const root = base("google", "https://generativelanguage.googleapis.com/v1beta")
      const auth = { "x-goog-api-key": env("GEMINI_API_KEY") ?? "", "content-type": "application/json" }
      if (r.kind === "image") {
        const data = await json(await fetch(`${root}/models/${model}:predict`, { method: "POST", headers: auth, body: JSON.stringify({ instances: [{ prompt }], parameters: { sampleCount: 1 } }) }))
        return { bytes: Buffer.from(data.predictions[0].bytesBase64Encoded, "base64"), ext: "png" }
      }
      let op = await json(await fetch(`${root}/models/${model}:predictLongRunning`, { method: "POST", headers: auth, body: JSON.stringify({ instances: [{ prompt }] }) }))
      while (!op.done) {
        await sleep(Number(env("METSCODE_STUDIO_POLL_MS") ?? 8000))
        op = await json(await fetch(`${root}/${op.name}`, { headers: auth }))
      }
      if (op.error) throw new Error(`veo: ${op.error.message}`)
      const uri = op.response?.generateVideoResponse?.generatedSamples?.[0]?.video?.uri
      return { bytes: await download(uri, { "x-goog-api-key": env("GEMINI_API_KEY") ?? "" }), ext: "mp4" }
    },
  },
]

export function ready(p: Provider) {
  return p.needs.every((n) => env(n))
}

export function pickProvider(kind: "image" | "video", wanted?: string): Provider {
  if (wanted) {
    const p = PROVIDERS.find((x) => x.id === wanted)
    if (!p) throw new Error(`Unknown studio provider "${wanted}". Try: ${PROVIDERS.map((x) => x.id).join(", ")}`)
    if (!p.kinds.includes(kind)) throw new Error(`${p.name} doesn't make ${kind}s`)
    if (!ready(p)) throw new Error(`${p.name} needs ${p.needs.join(" or ")}. Run: metscode accounts connect ${p.id}`)
    return p
  }
  // Your own keyed hosts first (better models), then keyless.
  const keyed = PROVIDERS.find((p) => p.kinds.includes(kind) && p.needs.length && ready(p))
  if (keyed) return keyed
  const free = PROVIDERS.find((p) => p.kinds.includes(kind) && !p.needs.length && !p.local)
  if (free) return free
  throw new Error(`No ${kind} provider is connected. Connect one with: metscode accounts connect fal (or openai, replicate, google)`)
}

interface Gallery {
  items: GenResult[]
}
const GALLERY = () => path.join(STUDIO_DIR, "gallery.json")
export const readGallery = (): Gallery => {
  try {
    return JSON.parse(readFileSync(GALLERY(), "utf8"))
  } catch {
    return { items: [] }
  }
}

export async function generate(r: GenRequest): Promise<GenResult> {
  const p = pickProvider(r.kind, r.provider)
  const model = r.model ?? p.models[r.kind]!
  const prompt = fullPrompt(r)
  const started = performance.now()
  const { bytes, ext } = await p.run(r, prompt, model)
  mkdirSync(STUDIO_DIR, { recursive: true })
  const created = new Date().toISOString()
  const file = path.join(STUDIO_DIR, `${created.replace(/[:.]/g, "-")}-${p.id}.${ext}`)
  writeFileSync(file, bytes)
  const result: GenResult = { file, provider: p.id, model, prompt, kind: r.kind, ms: Math.round(performance.now() - started), created }
  const g = readGallery()
  g.items.unshift(result)
  writeFileSync(GALLERY(), JSON.stringify(g, null, 1))
  writeGalleryPage()
  return result
}

export interface Shot {
  prompt: string
  move?: string
  seconds?: number
}
/** A reel: shots made in order, each starting from the last frame of the one before when the host takes a start image. */
export async function reel(opts: { shots: Shot[]; style?: string; provider?: string; model?: string; keyframes?: boolean }, onShot?: (i: number, r: GenResult) => void) {
  const results: GenResult[] = []
  let start: string | undefined
  for (const [i, shot] of opts.shots.entries()) {
    const r = await generate({ kind: "video", prompt: shot.prompt, move: shot.move, seconds: shot.seconds, style: opts.style, provider: opts.provider, model: opts.model, image: start })
    results.push(r)
    onShot?.(i, r)
    start = lastFrame(r.file)
  }
  const joined = joinClips(results.map((r) => r.file))
  return { shots: results, joined }
}

function hasFfmpeg() {
  return spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0
}
function lastFrame(video: string): string | undefined {
  if (!hasFfmpeg()) return undefined
  const out = video.replace(/\.mp4$/, "-last.jpg")
  spawnSync("ffmpeg", ["-y", "-sseof", "-0.1", "-i", video, "-frames:v", "1", out], { stdio: "ignore" })
  return existsSync(out) ? out : undefined
}
function joinClips(files: string[]): string | undefined {
  if (files.length < 2 || !hasFfmpeg()) return undefined
  const list = path.join(STUDIO_DIR, `reel-${Date.now()}.txt`)
  writeFileSync(list, files.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join("\n"))
  const out = list.replace(/\.txt$/, ".mp4")
  spawnSync("ffmpeg", ["-y", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", out], { stdio: "ignore" })
  return existsSync(out) ? out : undefined
}

export function writeGalleryPage() {
  const items = readGallery().items
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!)
  const cards = items
    .map((it) => {
      const src = path.basename(it.file)
      const media = it.kind === "video" ? `<video src="${esc(src)}" controls loop muted></video>` : `<img src="${esc(src)}" loading="lazy">`
      return `<figure>${media}<figcaption>${esc(it.prompt)}<span>${esc(it.provider)} · ${esc(it.model)} · ${(it.ms / 1000).toFixed(1)}s</span></figcaption></figure>`
    })
    .join("\n")
  const page = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Metscode Studio</title>
<style>:root{color-scheme:light dark;--bg:#0f0d17;--fg:#ece9f7;--mut:#9a93b8;--card:#1a1726}@media (prefers-color-scheme:light){:root{--bg:#f7f6fb;--fg:#1d1a2b;--mut:#5f5878;--card:#fff}}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.4 system-ui,sans-serif;padding:16px}h1{font-size:20px;margin:4px 0 16px}h1 b{color:#8f73ff}
main{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:12px}figure{margin:0;background:var(--card);border-radius:10px;overflow:hidden}
img,video{width:100%;display:block;aspect-ratio:1;object-fit:cover}figcaption{padding:8px 10px;font-size:13px}figcaption span{display:block;color:var(--mut);font-size:12px;margin-top:4px}</style>
<h1><b>Metscode</b> Studio · ${items.length} pieces</h1><main>${cards}</main>`
  mkdirSync(STUDIO_DIR, { recursive: true })
  writeFileSync(path.join(STUDIO_DIR, "index.html"), page)
  return path.join(STUDIO_DIR, "index.html")
}
