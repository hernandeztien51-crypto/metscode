// Accounts: one place to connect each provider's own plan, free ones first.
// You sign in yourself, with the provider's own login or a key from its own page. Metscode never
// creates accounts, accepts terms for you, or reuses anyone else's session.
// Keys you paste are kept in ~/.config/metscode/keys.json (readable only by you) and loaded at start.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"

export interface Account {
  id: string
  name: string
  /** key: paste a key from the provider's page. oauth: Metscode's built-in sign-in (device code / browser).
   *  cli: the provider's own CLI signs you in. none: works without an account. local: runs on your computer. */
  login: "key" | "oauth" | "cli" | "none" | "local"
  env: string[]
  /** Where to sign in or make a key: the provider's own page. */
  url?: string
  /** What the free plan gives, as published by the provider (check their page; plans change). */
  free?: string
  /** Command that signs you in, for login "oauth" or "cli". */
  command?: string[]
  /** Hosts whose rate-limit headers show this account's remaining quota. */
  hosts?: string[]
  kind?: "chat" | "image" | "video" | "agent"
  thirdParty?: boolean
  note?: string
}

export const ACCOUNTS: Account[] = [
  // No account at all
  { id: "opencode", name: "OpenCode Zen free models", login: "none", env: ["OPENCODE_API_KEY"], url: "https://opencode.ai/docs/zen", free: "free models (e.g. deepseek-v4.1-flash-free, big-pickle) with no key; paid models need a Zen key", hosts: ["opencode.ai"] },
  { id: "pollinations", name: "Pollinations (third-party, keyless)", login: "none", env: [], url: "https://pollinations.ai/terms", free: "no signup; one request at a time per IP; text model gpt-oss-20b, images via flux", hosts: ["text.pollinations.ai", "image.pollinations.ai"], thirdParty: true, note: "your prompts go to Pollinations, an open-source third party" },
  { id: "ovh", name: "OVHcloud AI Endpoints (no key)", login: "none", env: ["OVHCLOUD_API_KEY"], url: "https://www.ovhcloud.com/en/public-cloud/ai-endpoints/catalog/", free: "no key: 2 requests a minute per IP per model (OVHcloud's documented anonymous tier); DeepSeek V4.1 Flash and gpt-oss-120b. A key raises it to 400 a minute but needs a payment method", hosts: ["oai.endpoints.kepler.ai.cloud.ovh.net"] },
  { id: "ollama", name: "Ollama (local)", login: "local", env: [], url: "https://ollama.com/download", free: "free, runs on your computer; as large as your memory allows" },
  { id: "lmstudio", name: "LM Studio (local)", login: "local", env: [], url: "https://lmstudio.ai", free: "free, runs on your computer" },
  // Free plans with a key from the provider's own page (no card)
  { id: "openrouter", name: "OpenRouter", login: "key", env: ["OPENROUTER_API_KEY"], url: "https://openrouter.ai/settings/keys", free: ":free models: 20 req/min, 50 req/day (1,000/day once you have bought $10 of credits)", hosts: ["openrouter.ai"] },
  { id: "google", name: "Google AI Studio (Gemini)", login: "key", env: ["GEMINI_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY"], url: "https://aistudio.google.com/apikey", free: "5–15 req/min and 20–1,500 req/day depending on model; free-tier prompts may be used for training outside the EU/UK", hosts: ["generativelanguage.googleapis.com"] },
  { id: "groq", name: "Groq", login: "key", env: ["GROQ_API_KEY"], url: "https://console.groq.com/keys", free: "about 30 req/min and 1,000 req/day per model", hosts: ["api.groq.com"] },
  { id: "cerebras", name: "Cerebras", login: "key", env: ["CEREBRAS_API_KEY"], url: "https://cloud.cerebras.ai", free: "about 30 req/min and 1M tokens/day", hosts: ["api.cerebras.ai"] },
  { id: "mistral", name: "Mistral", login: "key", env: ["MISTRAL_API_KEY"], url: "https://console.mistral.ai/api-keys", free: "Experiment plan: free, large monthly token allowance, prompts may be used for training", hosts: ["api.mistral.ai"] },
  { id: "github-models", name: "GitHub Models", login: "key", env: ["GITHUB_TOKEN"], url: "https://github.com/settings/personal-access-tokens", free: "about 15 req/min and 150–1,000 req/day; token needs the models:read permission", hosts: ["models.github.ai"] },
  { id: "github-copilot", name: "GitHub Copilot", login: "oauth", env: [], command: ["auth", "login", "github-copilot"], url: "https://github.com/features/copilot", free: "Copilot Free plan or your paid plan; sign in with a code in your browser" },
  { id: "sambanova", name: "SambaNova", login: "key", env: ["SAMBANOVA_API_KEY"], url: "https://cloud.sambanova.ai", free: "free with no payment method: 20 requests a day each for gpt-oss-120b and Gemma 4 31B", hosts: ["api.sambanova.ai"] },
  { id: "nvidia", name: "NVIDIA NIM", login: "key", env: ["NVIDIA_API_KEY"], url: "https://build.nvidia.com", free: "free developer access, about 40 req/min", hosts: ["integrate.api.nvidia.com"] },
  { id: "huggingface", name: "Hugging Face", login: "key", env: ["HF_TOKEN"], url: "https://huggingface.co/settings/tokens", free: "small monthly credit for inference providers", hosts: ["router.huggingface.co"] },
  { id: "chutes", name: "Chutes", login: "key", env: ["CHUTES_API_KEY"], url: "https://chutes.ai", free: "community tier", hosts: ["llm.chutes.ai"] },
  { id: "cloudflare", name: "Cloudflare Workers AI", login: "key", env: ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"], url: "https://dash.cloudflare.com/profile/api-tokens", free: "10,000 neurons/day free" },
  // Agents with their own plans
  { id: "qoder", name: "Qoder", login: "cli", env: ["QODER_PERSONAL_ACCESS_TOKEN"], command: ["qoder", "login"], url: "https://qoder.com/account/integrations", free: "Qoder's own plan; sign in with `qoder login` (browser) or a personal access token", kind: "agent" },
  { id: "freebuff", name: "Freebuff", login: "cli", env: [], command: ["freebuff"], url: "https://freebuff.com", free: "100 Freebucks a day; interactive only, sign in once inside Freebuff", kind: "agent", note: "Freebuff has no headless mode or API, so Metscode launches it as it is" },
  { id: "codebuff", name: "Codebuff", login: "key", env: ["CODEBUFF_API_KEY"], url: "https://www.codebuff.com", free: "Codebuff's own plan", kind: "agent" },
  // Paid, with your key
  { id: "deepseek", name: "DeepSeek", login: "key", env: ["DEEPSEEK_API_KEY"], url: "https://platform.deepseek.com/api_keys", free: "pay as you go (V4.1 Flash $0.30 in / $1.20 out per 1M tokens, half price off-peak)", hosts: ["api.deepseek.com"] },
  { id: "nebius", name: "Nebius Token Factory", login: "key", env: ["NEBIUS_API_KEY"], url: "https://docs.tokenfactory.nebius.com/", free: "paid; Kimi K3.1 Pro, GLM 5.3, DeepSeek", hosts: ["api.tokenfactory.nebius.com"] },
  { id: "scaleway", name: "Scaleway", login: "key", env: ["SCALEWAY_API_KEY"], url: "https://www.scaleway.com/en/docs/generative-apis/", free: "paid; GLM 5.3, DeepSeek V4.1 Flash (EU hosting)", hosts: ["api.scaleway.ai"] },
  { id: "siliconflow", name: "SiliconFlow", login: "key", env: ["SILICONFLOW_API_KEY"], url: "https://cloud.siliconflow.com/models", free: "paid; Qwen3.8 2.4T, DeepSeek V4 Pro", hosts: ["api.siliconflow.com"] },
  { id: "xiaomi", name: "Xiaomi MiMo", login: "key", env: ["XIAOMI_API_KEY"], url: "https://platform.xiaomimimo.com/#/docs", free: "paid; MiMo V2.6 Pro", hosts: ["api.xiaomimimo.com"] },
  { id: "anthropic", name: "Anthropic (Claude)", login: "key", env: ["ANTHROPIC_API_KEY"], url: "https://console.anthropic.com/settings/keys", free: "paid", hosts: ["api.anthropic.com"] },
  { id: "openai", name: "OpenAI", login: "key", env: ["OPENAI_API_KEY"], url: "https://platform.openai.com/api-keys", free: "paid; also used for images and video", hosts: ["api.openai.com"] },
  { id: "xai", name: "xAI (Grok)", login: "key", env: ["XAI_API_KEY"], url: "https://console.x.ai", free: "paid", hosts: ["api.x.ai"] },
  { id: "moonshot", name: "Moonshot (Kimi)", login: "key", env: ["MOONSHOT_API_KEY"], url: "https://platform.moonshot.ai/console/api-keys", free: "paid", hosts: ["api.moonshot.ai"] },
  { id: "zai", name: "Z.ai (GLM)", login: "key", env: ["ZAI_API_KEY"], url: "https://z.ai/manage-apikey/apikey-list", free: "paid; some Flash models free", hosts: ["api.z.ai"] },
  { id: "together", name: "Together AI", login: "key", env: ["TOGETHER_API_KEY"], url: "https://api.together.ai/settings/api-keys", free: "paid; also images", hosts: ["api.together.xyz"] },
  { id: "fireworks", name: "Fireworks", login: "key", env: ["FIREWORKS_API_KEY"], url: "https://fireworks.ai/account/api-keys", free: "paid", hosts: ["api.fireworks.ai"] },
  { id: "deepinfra", name: "DeepInfra", login: "key", env: ["DEEPINFRA_API_KEY"], url: "https://deepinfra.com/dash/api_keys", free: "paid", hosts: ["api.deepinfra.com"] },
  // Images and video
  { id: "fal", name: "fal (image + video)", login: "key", env: ["FAL_KEY"], url: "https://fal.ai/dashboard/keys", free: "paid per image or second of video", kind: "video", hosts: ["queue.fal.run", "fal.run"] },
  { id: "replicate", name: "Replicate (image + video)", login: "key", env: ["REPLICATE_API_TOKEN"], url: "https://replicate.com/account/api-tokens", free: "paid per run", kind: "video", hosts: ["api.replicate.com"] },
  { id: "stability", name: "Stability AI (images)", login: "key", env: ["STABILITY_API_KEY"], url: "https://platform.stability.ai/account/keys", free: "some free credits on signup", kind: "image", hosts: ["api.stability.ai"] },
  { id: "comfyui", name: "ComfyUI or Stable Diffusion WebUI (local)", login: "local", env: [], url: "https://www.comfy.org/download", free: "free, runs on your computer", kind: "image" },
]

const CONFIG_DIR = () =>
  process.env.OPENCODE_CONFIG_DIR ?? path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "metscode")
export const KEYS_FILE = () => path.join(CONFIG_DIR(), "keys.json")

export function readKeys(): Record<string, string> {
  try {
    return JSON.parse(readFileSync(KEYS_FILE(), "utf8"))
  } catch {
    return {}
  }
}

export function saveKey(env: string, value: string | undefined) {
  const keys = readKeys()
  if (value) keys[env] = value
  else delete keys[env]
  mkdirSync(path.dirname(KEYS_FILE()), { recursive: true })
  writeFileSync(KEYS_FILE(), JSON.stringify(keys, null, 2) + "\n", { mode: 0o600 })
  try {
    chmodSync(KEYS_FILE(), 0o600)
  } catch {}
  if (value) process.env[env] = value
  else delete process.env[env]
}

/** Put saved keys into the environment. Keys already set in your shell win. */
export function loadKeys() {
  if (!existsSync(KEYS_FILE())) return
  for (const [env, value] of Object.entries(readKeys())) if (!process.env[env] && value) process.env[env] = value
}

export function connected(a: Account, onPath: (cmd: string) => boolean): boolean {
  if (a.login === "none") return true
  if (a.login === "local") return false
  if (a.env.length && a.env.some((e) => process.env[e])) return true
  if (a.login === "cli" && a.command) return onPath(a.command[0])
  return false
}
