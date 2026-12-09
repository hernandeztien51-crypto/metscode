// Metscode provider catalog. Everything here is a documented, public API that you use
// with your own key (or a local server that needs none). `verified` marks base URLs
// checked against the provider's docs while building Metscode; the rest come from
// memory of those docs and are worth a glance if a host fails. `metscode providers refresh`
// asks each host's own /models endpoint for its current model list.

export type EffortStyle = "reasoning_effort" | "openrouter" | "thinking" | "none"

export interface CatalogHost {
  id: string
  name: string
  /** OpenAI-compatible base URL (…/v1). */
  baseURL: string
  /** Env var(s) holding your key. Empty for local servers. */
  env: string[]
  /** Starter models; `metscode providers refresh` replaces them with the host's live list. */
  models: string[]
  group: "no-login" | "local" | "cloud" | "router" | "builtin"
  /** Third-party keyless service: no account, but your prompts go to that third party. */
  thirdParty?: boolean
  effort?: EffortStyle
  verified?: boolean
  signup?: string
  note?: string
}

/** Built into opencode/Metscode through models.dev: just set the key. */
export const BUILTIN: { id: string; name: string; env: string[]; note?: string }[] = [
  { id: "opencode", name: "OpenCode Zen", env: ["OPENCODE_API_KEY"], note: "free models work with no key and no login" },
  { id: "openai", name: "OpenAI", env: ["OPENAI_API_KEY"] },
  { id: "anthropic", name: "Anthropic", env: ["ANTHROPIC_API_KEY"] },
  { id: "google", name: "Google AI Studio (Gemini)", env: ["GOOGLE_GENERATIVE_AI_API_KEY", "GEMINI_API_KEY"] },
  { id: "deepseek", name: "DeepSeek", env: ["DEEPSEEK_API_KEY"] },
  { id: "openrouter", name: "OpenRouter", env: ["OPENROUTER_API_KEY"], note: "has :free models" },
  { id: "groq", name: "Groq", env: ["GROQ_API_KEY"] },
  { id: "mistral", name: "Mistral", env: ["MISTRAL_API_KEY"] },
  { id: "xai", name: "xAI (Grok)", env: ["XAI_API_KEY"] },
  { id: "cerebras", name: "Cerebras", env: ["CEREBRAS_API_KEY"] },
  { id: "togetherai", name: "Together AI", env: ["TOGETHER_API_KEY"] },
  { id: "fireworks-ai", name: "Fireworks", env: ["FIREWORKS_API_KEY"] },
  { id: "deepinfra", name: "DeepInfra", env: ["DEEPINFRA_API_KEY"] },
  { id: "github-copilot", name: "GitHub Copilot", env: [], note: "sign in with `metscode auth login`" },
  { id: "github-models", name: "GitHub Models", env: ["GITHUB_TOKEN"] },
  { id: "amazon-bedrock", name: "Amazon Bedrock", env: ["AWS_ACCESS_KEY_ID", "AWS_PROFILE"] },
  { id: "azure", name: "Azure OpenAI", env: ["AZURE_API_KEY"] },
  { id: "google-vertex", name: "Google Vertex AI", env: ["GOOGLE_APPLICATION_CREDENTIALS"] },
  { id: "huggingface", name: "Hugging Face Inference", env: ["HF_TOKEN"] },
  { id: "vercel", name: "Vercel AI Gateway", env: ["AI_GATEWAY_API_KEY"] },
  { id: "cloudflare-workers-ai", name: "Cloudflare Workers AI", env: ["CLOUDFLARE_API_TOKEN"] },
  { id: "perplexity", name: "Perplexity", env: ["PERPLEXITY_API_KEY"] },
  { id: "moonshotai", name: "Moonshot (Kimi)", env: ["MOONSHOT_API_KEY"] },
  { id: "zhipuai", name: "Zhipu (GLM)", env: ["ZHIPU_API_KEY"] },
  { id: "alibaba", name: "Alibaba Model Studio (Qwen)", env: ["DASHSCOPE_API_KEY"] },
  { id: "ollama", name: "Ollama (local)", env: [], note: "no key; finds your pulled models on its own" },
  { id: "lmstudio", name: "LM Studio (local)", env: [], note: "no key; finds loaded models on its own" },
  { id: "vllm", name: "vLLM (local)", env: [], note: "no key" },
  { id: "cloudflare-ai-gateway", name: "Cloudflare AI Gateway (unified API)", env: ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_GATEWAY_ID"] },
]

/** Extra OpenAI-compatible hosts Metscode adds as providers. */
export const HOSTS: CatalogHost[] = [
  // Local: no key, no login, nothing leaves your machine.
  { id: "llamacpp", name: "llama.cpp server (local)", baseURL: "http://127.0.0.1:8080/v1", env: [], models: ["local-model"], group: "local", verified: true },
  { id: "jan", name: "Jan (local)", baseURL: "http://127.0.0.1:1337/v1", env: [], models: ["local-model"], group: "local" },
  // Third-party keyless (vetted: open-source project, public docs and terms, says which model it serves).
  { id: "pollinations", name: "Pollinations · third-party keyless", baseURL: "https://text.pollinations.ai/openai", env: [], models: ["gpt-oss-20b"], group: "no-login", thirdParty: true, verified: true, signup: "https://pollinations.ai/terms", note: "no account; one request at a time per IP; your prompts go to Pollinations" },
  // Routers.
  { id: "requesty", name: "Requesty", baseURL: "https://router.requesty.ai/v1", env: ["REQUESTY_API_KEY"], models: ["deepseek/deepseek-v4.1-flash"], group: "router", effort: "reasoning_effort", verified: true },
  { id: "llmgateway", name: "LLM Gateway", baseURL: "https://api.llmgateway.io/v1", env: ["LLM_GATEWAY_API_KEY"], models: ["auto"], group: "router" },
  { id: "evolink", name: "EvoLink", baseURL: "https://api.evolink.ai/v1", env: ["EVOLINK_API_KEY"], models: ["deepseek-v4.1-flash-1017"], group: "router", effort: "reasoning_effort" },
  // Cloud hosts.
  { id: "siliconflow", name: "SiliconFlow", baseURL: "https://api.siliconflow.com/v1", env: ["SILICONFLOW_API_KEY"], models: ["deepseek-ai/DeepSeek-V4.1-Flash-1017", "Qwen/Qwen3-Coder-480B-A35B-Instruct"], group: "cloud", effort: "reasoning_effort" },
  { id: "novita", name: "Novita AI", baseURL: "https://api.novita.ai/openai", env: ["NOVITA_API_KEY"], models: ["deepseek/deepseek-v4.1-flash-1017"], group: "cloud", effort: "reasoning_effort" },
  { id: "atlascloud", name: "Atlas Cloud", baseURL: "https://api.atlascloud.ai/v1", env: ["ATLASCLOUD_API_KEY"], models: ["deepseek-ai/deepseek-v4.1-flash-1017"], group: "cloud", effort: "reasoning_effort" },
  { id: "hyperbolic", name: "Hyperbolic", baseURL: "https://api.hyperbolic.xyz/v1", env: ["HYPERBOLIC_API_KEY"], models: ["deepseek-ai/DeepSeek-V3"], group: "cloud" },
  { id: "nebius", name: "Nebius AI Studio", baseURL: "https://api.studio.nebius.com/v1", env: ["NEBIUS_API_KEY"], models: ["deepseek-ai/DeepSeek-V3"], group: "cloud" },
  { id: "sambanova", name: "SambaNova", baseURL: "https://api.sambanova.ai/v1", env: ["SAMBANOVA_API_KEY"], models: ["DeepSeek-V3-0324"], group: "cloud" },
  { id: "chutes", name: "Chutes", baseURL: "https://llm.chutes.ai/v1", env: ["CHUTES_API_KEY"], models: ["deepseek-ai/DeepSeek-V3"], group: "cloud" },
  { id: "nvidia", name: "NVIDIA NIM", baseURL: "https://integrate.api.nvidia.com/v1", env: ["NVIDIA_API_KEY"], models: ["deepseek-ai/deepseek-r1"], group: "cloud" },
  { id: "baseten", name: "Baseten Model APIs", baseURL: "https://inference.baseten.co/v1", env: ["BASETEN_API_KEY"], models: ["deepseek-ai/DeepSeek-V3-0324"], group: "cloud" },
  { id: "featherless", name: "Featherless", baseURL: "https://api.featherless.ai/v1", env: ["FEATHERLESS_API_KEY"], models: ["deepseek-ai/DeepSeek-V3-0324"], group: "cloud" },
  { id: "inference-net", name: "Inference.net", baseURL: "https://api.inference.net/v1", env: ["INFERENCE_API_KEY"], models: ["deepseek/deepseek-v3-0324/fp-8"], group: "cloud" },
  { id: "kluster", name: "kluster.ai", baseURL: "https://api.kluster.ai/v1", env: ["KLUSTER_API_KEY"], models: ["deepseek-ai/DeepSeek-V3-0324"], group: "cloud" },
  { id: "parasail", name: "Parasail", baseURL: "https://api.parasail.io/v1", env: ["PARASAIL_API_KEY"], models: ["parasail-deepseek-v3"], group: "cloud" },
  { id: "lambda", name: "Lambda Inference", baseURL: "https://api.lambda.ai/v1", env: ["LAMBDA_API_KEY"], models: ["deepseek-v3-0324"], group: "cloud" },
  { id: "scaleway", name: "Scaleway Generative APIs", baseURL: "https://api.scaleway.ai/v1", env: ["SCW_SECRET_KEY"], models: ["deepseek-r1-distill-llama-70b"], group: "cloud" },
  { id: "ovhcloud", name: "OVHcloud AI Endpoints", baseURL: "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1", env: ["OVH_AI_ENDPOINTS_ACCESS_TOKEN"], models: ["DeepSeek-R1-Distill-Llama-70B"], group: "cloud" },
  { id: "minimax", name: "MiniMax", baseURL: "https://api.minimax.io/v1", env: ["MINIMAX_API_KEY"], models: ["MiniMax-M2"], group: "cloud" },
  { id: "zai", name: "Z.ai (GLM)", baseURL: "https://api.z.ai/api/paas/v4", env: ["ZAI_API_KEY"], models: ["glm-4.6"], group: "cloud", effort: "thinking" },
  { id: "volcengine", name: "Volcengine Ark", baseURL: "https://ark.cn-beijing.volces.com/api/v3", env: ["ARK_API_KEY"], models: ["deepseek-v3-250324"], group: "cloud" },
  { id: "upstage", name: "Upstage", baseURL: "https://api.upstage.ai/v1", env: ["UPSTAGE_API_KEY"], models: ["solar-pro2"], group: "cloud" },
  { id: "ai21", name: "AI21", baseURL: "https://api.ai21.com/studio/v1", env: ["AI21_API_KEY"], models: ["jamba-large"], group: "cloud" },
  { id: "cohere-compat", name: "Cohere (compatibility API)", baseURL: "https://api.cohere.ai/compatibility/v1", env: ["COHERE_API_KEY"], models: ["command-a-03-2025"], group: "cloud" },
]

/** The ten-plus places that serve DeepSeek V4.1 Flash, merged into one model. */
export const DEEPSEEK_POOL: { id: string; name: string; baseURL: string; model: string; env: string[]; effort: EffortStyle; verified?: boolean }[] = [
  { id: "deepseek", name: "DeepSeek (official)", baseURL: "https://api.deepseek.com", model: "deepseek-flash", env: ["DEEPSEEK_API_KEY"], effort: "thinking", verified: true },
  { id: "deepinfra", name: "DeepInfra", baseURL: "https://api.deepinfra.com/v1/openai", model: "deepseek-ai/DeepSeek-V4.1-Flash-1017", env: ["DEEPINFRA_API_KEY"], effort: "reasoning_effort", verified: true },
  { id: "together", name: "Together AI", baseURL: "https://api.together.xyz/v1", model: "deepseek-ai/DeepSeek-V4.1-Flash-1017", env: ["TOGETHER_API_KEY"], effort: "reasoning_effort" },
  { id: "fireworks", name: "Fireworks", baseURL: "https://api.fireworks.ai/inference/v1", model: "accounts/fireworks/models/deepseek-v4p1-flash-1017", env: ["FIREWORKS_API_KEY"], effort: "reasoning_effort" },
  { id: "novita", name: "Novita AI", baseURL: "https://api.novita.ai/openai", model: "deepseek/deepseek-v4.1-flash-1017", env: ["NOVITA_API_KEY"], effort: "reasoning_effort" },
  { id: "siliconflow", name: "SiliconFlow", baseURL: "https://api.siliconflow.com/v1", model: "deepseek-ai/DeepSeek-V4.1-Flash-1017", env: ["SILICONFLOW_API_KEY"], effort: "reasoning_effort" },
  { id: "openrouter", name: "OpenRouter", baseURL: "https://openrouter.ai/api/v1", model: "deepseek/deepseek-v4.1-flash", env: ["OPENROUTER_API_KEY"], effort: "openrouter" },
  { id: "alibaba", name: "Alibaba Model Studio", baseURL: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1", model: "deepseek-v4.1-flash-1017", env: ["DASHSCOPE_API_KEY"], effort: "reasoning_effort" },
  { id: "atlascloud", name: "Atlas Cloud", baseURL: "https://api.atlascloud.ai/v1", model: "deepseek-ai/deepseek-v4.1-flash-1017", env: ["ATLASCLOUD_API_KEY"], effort: "reasoning_effort" },
  { id: "vercel", name: "Vercel AI Gateway", baseURL: "https://ai-gateway.vercel.sh/v1", model: "deepseek/deepseek-v4.1-flash-1017", env: ["AI_GATEWAY_API_KEY"], effort: "reasoning_effort" },
  { id: "requesty", name: "Requesty", baseURL: "https://router.requesty.ai/v1", model: "deepseek-v4.1-flash", env: ["REQUESTY_API_KEY"], effort: "reasoning_effort", verified: true },
  { id: "evolink", name: "EvoLink", baseURL: "https://api.evolink.ai/v1", model: "deepseek-v4.1-flash-1017", env: ["EVOLINK_API_KEY"], effort: "reasoning_effort" },
]

export const EFFORT_LEVELS = ["off", "low", "medium", "high", "max"] as const

export function effortVariants(levels: readonly string[] = EFFORT_LEVELS) {
  return levels.map((id) => ({ id, settings: { reasoningEffort: id === "off" ? "none" : id } }))
}

/** Five opencode-family agents Metscode can hand a task to. */
export const AGENTS = [
  { id: "agent-opencode", name: "OpenCode (upstream)", file: "cli-agent.ts", settings: { preset: "opencode" }, install: "npm i -g opencode-ai" },
  { id: "agent-kilo", name: "Kilo Code CLI", file: "cli-agent.ts", settings: { preset: "kilo" }, install: "npm i -g @kilocode/cli" },
  { id: "agent-crush", name: "Crush (the original OpenCode)", file: "cli-agent.ts", settings: { preset: "crush" }, install: "npm i -g @charmland/crush" },
  { id: "qoder", name: "Qoder CLI", file: "qoder.ts", settings: {}, install: "curl -fsSL https://qoder.com/install | bash (or npm i -g @qoder-ai/qodercli); then qoder login" },
  { id: "codebuff", name: "Codebuff", file: "codebuff.ts", settings: {}, install: "set CODEBUFF_API_KEY (codebuff.com)" },
] as const

// ---------- Pools for every model that more than one host serves ----------

/** Connection details for hosts that can sit in a pool. */
export const POOL_HOSTS: Record<string, { name: string; baseURL: string; env: string[]; effort: EffortStyle; publicKey?: string; anonymous?: boolean }> = {
  // OpenCode Zen's free models need no account: opencode itself sends the key "public" for them.
  // With your own Zen key (OPENCODE_API_KEY) that key is used instead. Ids from opencode's model catalog, Dec 2026.
  zen: { name: "OpenCode Zen (free models)", baseURL: "https://opencode.ai/inference/openai/v1", env: ["OPENCODE_API_KEY"], effort: "reasoning_effort", publicKey: "public" },
  ...Object.fromEntries(DEEPSEEK_POOL.map((h) => [h.id, { name: h.name, baseURL: h.baseURL, env: h.env, effort: h.effort === "thinking" ? "thinking" : h.effort }])),
  deepseek: { name: "DeepSeek (official)", baseURL: "https://api.deepseek.com", env: ["DEEPSEEK_API_KEY"], effort: "thinking" },
  groq: { name: "Groq", baseURL: "https://api.groq.com/openai/v1", env: ["GROQ_API_KEY"], effort: "reasoning_effort" },
  cerebras: { name: "Cerebras", baseURL: "https://api.cerebras.ai/v1", env: ["CEREBRAS_API_KEY"], effort: "reasoning_effort" },
  moonshot: { name: "Moonshot (Kimi)", baseURL: "https://api.moonshot.ai/v1", env: ["MOONSHOT_API_KEY"], effort: "none" },
  zai: { name: "Z.ai (GLM)", baseURL: "https://api.z.ai/api/paas/v4", env: ["ZAI_API_KEY"], effort: "thinking" },
  mistral: { name: "Mistral", baseURL: "https://api.mistral.ai/v1", env: ["MISTRAL_API_KEY"], effort: "none" },
  minimax: { name: "MiniMax", baseURL: "https://api.minimax.io/v1", env: ["MINIMAX_API_KEY"], effort: "none" },
  nvidia: { name: "NVIDIA NIM", baseURL: "https://integrate.api.nvidia.com/v1", env: ["NVIDIA_API_KEY"], effort: "none" },
  sambanova: { name: "SambaNova", baseURL: "https://api.sambanova.ai/v1", env: ["SAMBANOVA_API_KEY"], effort: "none" },
  nebius: { name: "Nebius Token Factory", baseURL: "https://api.tokenfactory.nebius.com/v1", env: ["NEBIUS_API_KEY"], effort: "reasoning_effort" },
  // Your own Zen key, for Zen's paid models (kept apart from the free "zen" host so free use never needs a key).
  zenkey: { name: "OpenCode Zen (your key)", baseURL: "https://opencode.ai/inference/openai/v1", env: ["OPENCODE_API_KEY"], effort: "reasoning_effort" },
  // OVHcloud documents anonymous use: 2 requests a minute per IP per model with no key, 400 with your key.
  ovh: { name: "OVHcloud AI Endpoints", baseURL: "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1", env: ["OVHCLOUD_API_KEY"], effort: "reasoning_effort", anonymous: true },
  scaleway: { name: "Scaleway Generative APIs", baseURL: "https://api.scaleway.ai/v1", env: ["SCALEWAY_API_KEY"], effort: "reasoning_effort" },
  xiaomi: { name: "Xiaomi MiMo", baseURL: "https://api.xiaomimimo.com/v1", env: ["XIAOMI_API_KEY"], effort: "none" },
  lmstudio: { name: "LM Studio (local)", baseURL: "http://127.0.0.1:1234/v1", env: [], effort: "reasoning_effort" },
  hyperbolic: { name: "Hyperbolic", baseURL: "https://api.hyperbolic.xyz/v1", env: ["HYPERBOLIC_API_KEY"], effort: "none" },
  chutes: { name: "Chutes", baseURL: "https://llm.chutes.ai/v1", env: ["CHUTES_API_KEY"], effort: "none" },
  baseten: { name: "Baseten Model APIs", baseURL: "https://inference.baseten.co/v1", env: ["BASETEN_API_KEY"], effort: "none" },
  ollama: { name: "Ollama (local)", baseURL: "http://127.0.0.1:11434/v1", env: [], effort: "reasoning_effort" },
  openai: { name: "OpenAI", baseURL: "https://api.openai.com/v1", env: ["OPENAI_API_KEY"], effort: "reasoning_effort" },
  pollinations: { name: "Pollinations (third-party keyless)", baseURL: "https://text.pollinations.ai/openai", env: [], effort: "none" },
}

export interface PoolModelDef {
  name: string
  reasoning: boolean
  /** host id -> that host's own model id */
  hosts: Record<string, string>
}

/**
 * Starter pools. Host model ids other than DeepSeek V4.1's come from memory of each host's catalog;
 * `metscode providers refresh` rebuilds these from every host's live /models list.
 */
/** What `pool/auto` tries, in order: strongest pools first, then everything free, then your own computer. */
export const AUTO_CHAIN = ["kimi-k3.1-pro", "glm-5.3", "deepseek-v4-pro", "qwen3.8-2.4t", "mimo-v2.6-pro", "deepseek-v4.1-flash", "kimi-k2.6", "glm-5.2", "qwen3-coder-480b", "free-mix"]

export const POOLS: Record<string, PoolModelDef> = {
  "deepseek-v4.1-flash": {
    name: "DeepSeek V4.1 Flash",
    reasoning: true,
    hosts: { ...Object.fromEntries(DEEPSEEK_POOL.map((h) => [h.id, h.model])), zen: "deepseek-v4.1-flash-free", scaleway: "deepseek-v4.1-flash-1017", ovh: "deepseek-v4.1-flash-1017" },
  },
  // Newest open-weight leaders (Dec 2026). Ids from opencode's bundled model catalog of each host.
  "kimi-k3.1-pro": {
    name: "Kimi K3.1 Pro",
    reasoning: true,
    hosts: { moonshot: "kimi-k3.1-pro", openrouter: "moonshotai/kimi-k3.1-pro", nebius: "moonshotai/Kimi-K3.1-Pro", together: "moonshotai/Kimi-K3.1-Pro", zenkey: "kimi-k3.1-pro" },
  },
  "glm-5.3": {
    name: "GLM 5.3",
    reasoning: true,
    hosts: { zai: "glm-5.3", openrouter: "z-ai/glm-5.3", nebius: "zai-org/GLM-5.3", together: "zai-org/GLM-5.3", deepinfra: "zai-org/GLM-5.3", chutes: "zai-org/GLM-5.3", sambanova: "GLM-5.3", scaleway: "glm-5.3", zenkey: "glm-5.3" },
  },
  "qwen3.8-2.4t": {
    name: "Qwen3.8 2.4T",
    reasoning: true,
    hosts: { openrouter: "qwen/qwen3.8-2.4t-a95b", siliconflow: "Qwen/Qwen3.8-2.4T-A95B", chutes: "Qwen/Qwen3.8-2.4T-A95B", novita: "qwen/qwen3.8-2.4t-a95b" },
  },
  "mimo-v2.6-pro": { name: "MiMo V2.6 Pro", reasoning: true, hosts: { xiaomi: "mimo-v2.6-pro", openrouter: "xiaomi/mimo-v2.6-pro" } },
  "deepseek-v4-pro": {
    name: "DeepSeek V4 Pro",
    reasoning: true,
    hosts: { deepseek: "deepseek-v4-pro", openrouter: "deepseek/deepseek-v4-pro", together: "deepseek-ai/DeepSeek-V4-Pro", deepinfra: "deepseek-ai/DeepSeek-V4-Pro", fireworks: "accounts/fireworks/models/deepseek-v4-pro", siliconflow: "deepseek-ai/DeepSeek-V4-Pro", novita: "deepseek/deepseek-v4-pro" },
  },
  "kimi-k2.6": { name: "Kimi K2.6", reasoning: true, hosts: { moonshot: "kimi-k2.6", openrouter: "moonshotai/kimi-k2.6", together: "moonshotai/Kimi-K2.6", deepinfra: "moonshotai/Kimi-K2.6", fireworks: "accounts/fireworks/models/kimi-k2p6" } },
  "glm-5.2": { name: "GLM 5.2", reasoning: true, hosts: { zai: "glm-5.2", openrouter: "z-ai/glm-5.2", deepinfra: "zai-org/GLM-5.2", together: "zai-org/GLM-5.2", fireworks: "accounts/fireworks/models/glm-5p2" } },
  // Not one model: the strongest model you can reach right now. Its hosts come from the pools in AUTO_CHAIN.
  auto: { name: "Auto (strongest available; never stops while any host or local model answers)", reasoning: true, hosts: {} },
  // Not one model: the best free models on your own free accounts, best first. Each host is your own account.
  "free-mix": {
    name: "Free mix (best free model available, different models)",
    reasoning: false,
    hosts: {
      zen: "deepseek-v4.1-flash-free",
      "openrouter#ultra": "nvidia/nemotron-3-ultra-550b-a55b:free",
      openrouter: "recursive/flint-v1.0:free",
      "openrouter#gemma": "google/gemma-4-31b-it:free",
      groq: "openai/gpt-oss-120b",
      sambanova: "gpt-oss-120b",
      cerebras: "gpt-oss-120b",
      "zen#hy4": "hy4-flash-free",
      "zen#mimo": "mimo-v2.6-flash-free",
      nvidia: "openai/gpt-oss-120b",
      "zen#nemotron": "nemotron-3.5-super-vl-free",
      "zen#pickle": "big-pickle",
      "ovh#ds": "deepseek-v4.1-flash-1017",
      ovh: "gpt-oss-120b",
      pollinations: "gpt-oss-20b",
      // "auto": the largest chat model you have installed.
      ollama: "auto",
      lmstudio: "auto",
    },
  },
  "deepseek-r1": {
    name: "DeepSeek R1",
    reasoning: true,
    hosts: { together: "deepseek-ai/DeepSeek-R1", fireworks: "accounts/fireworks/models/deepseek-r1", deepinfra: "deepseek-ai/DeepSeek-R1", openrouter: "deepseek/deepseek-r1", siliconflow: "deepseek-ai/DeepSeek-R1", novita: "deepseek/deepseek-r1", nvidia: "deepseek-ai/deepseek-r1" },
  },
  "qwen3-coder-480b": {
    name: "Qwen3 Coder 480B",
    reasoning: false,
    hosts: { together: "Qwen/Qwen3-Coder-480B-A35B-Instruct-FP8", fireworks: "accounts/fireworks/models/qwen3-coder-480b-a35b-instruct", deepinfra: "Qwen/Qwen3-Coder-480B-A35B-Instruct", openrouter: "qwen/qwen3-coder", siliconflow: "Qwen/Qwen3-Coder-480B-A35B-Instruct", novita: "qwen/qwen3-coder-480b-a35b-instruct", cerebras: "qwen-3-coder-480b" },
  },
  "qwen3-235b": {
    name: "Qwen3 235B Instruct",
    reasoning: false,
    hosts: { cerebras: "qwen-3-235b-a22b-instruct-2507", together: "Qwen/Qwen3-235B-A22B-Instruct-2507-tput", fireworks: "accounts/fireworks/models/qwen3-235b-a22b-instruct-2507", deepinfra: "Qwen/Qwen3-235B-A22B-Instruct-2507", openrouter: "qwen/qwen3-235b-a22b-2507" },
  },
  "kimi-k2": {
    name: "Kimi K2",
    reasoning: false,
    hosts: { moonshot: "kimi-k2-0905-preview", groq: "moonshotai/kimi-k2-instruct-0905", together: "moonshotai/Kimi-K2-Instruct-0905", fireworks: "accounts/fireworks/models/kimi-k2-instruct-0905", deepinfra: "moonshotai/Kimi-K2-Instruct-0905", openrouter: "moonshotai/kimi-k2-0905", novita: "moonshotai/kimi-k2-0905", siliconflow: "moonshotai/Kimi-K2-Instruct-0905" },
  },
  "glm-4.6": {
    name: "GLM 4.6",
    reasoning: true,
    hosts: { zai: "glm-4.6", openrouter: "z-ai/glm-4.6", deepinfra: "zai-org/GLM-4.6", together: "zai-org/GLM-4.6", fireworks: "accounts/fireworks/models/glm-4p6", novita: "zai-org/glm-4.6", siliconflow: "zai-org/GLM-4.6", cerebras: "zai-glm-4.6" },
  },
  "gpt-oss-120b": {
    name: "gpt-oss 120B",
    reasoning: true,
    hosts: { groq: "openai/gpt-oss-120b", cerebras: "gpt-oss-120b", together: "openai/gpt-oss-120b", fireworks: "accounts/fireworks/models/gpt-oss-120b", deepinfra: "openai/gpt-oss-120b", openrouter: "openai/gpt-oss-120b", novita: "openai/gpt-oss-120b", ollama: "gpt-oss:120b" },
  },
  "gpt-oss-20b": {
    name: "gpt-oss 20B",
    reasoning: true,
    hosts: { groq: "openai/gpt-oss-20b", together: "openai/gpt-oss-20b", fireworks: "accounts/fireworks/models/gpt-oss-20b", deepinfra: "openai/gpt-oss-20b", openrouter: "openai/gpt-oss-20b", ollama: "gpt-oss:20b" },
  },
  "llama-3.3-70b": {
    name: "Llama 3.3 70B",
    reasoning: false,
    hosts: { groq: "llama-3.3-70b-versatile", cerebras: "llama-3.3-70b", together: "meta-llama/Llama-3.3-70B-Instruct-Turbo", fireworks: "accounts/fireworks/models/llama-v3p3-70b-instruct", deepinfra: "meta-llama/Llama-3.3-70B-Instruct", openrouter: "meta-llama/llama-3.3-70b-instruct", sambanova: "Meta-Llama-3.3-70B-Instruct", nvidia: "meta/llama-3.3-70b-instruct" },
  },
  "mistral-small-3.2": {
    name: "Mistral Small 3.2",
    reasoning: false,
    hosts: { mistral: "mistral-small-latest", openrouter: "mistralai/mistral-small-3.2-24b-instruct", deepinfra: "mistralai/Mistral-Small-3.2-24B-Instruct-2506" },
  },
  "minimax-m2": {
    name: "MiniMax M2",
    reasoning: true,
    hosts: { minimax: "MiniMax-M2", openrouter: "minimax/minimax-m2", novita: "minimax/minimax-m2" },
  },
}

/** A host-neutral key for a model id, so the same model from different hosts lines up. */
export function canonicalModel(id: string): string {
  let s = id.toLowerCase().replace(/^accounts\/[^/]+\/models\//, "")
  s = s.split("/").pop() ?? s
  s = s.replace(/:free$|:latest$/, "")
  s = s.replace(/(\d)p(\d)/g, "$1.$2") // fireworks: v3p3 -> v3.3
  s = s.replace(/^meta-(?=llama)/, "").replace(/llama-v(\d)/, "llama-$1")
  s = s.replace(/(-instruct|-turbo|-fp8|-tput|-versatile|-preview|-chat|-hf)+/g, "")
  s = s.replace(/[_ ]/g, "-").replace(/-+/g, "-").replace(/-$/, "")
  return s
}

/** Group live model lists (host id -> model ids) into pools of models served by 2+ hosts. */
export function autoPools(live: Record<string, string[]>): Record<string, Record<string, string>> {
  const groups = new Map<string, Record<string, string>>()
  for (const [host, ids] of Object.entries(live)) {
    for (const id of ids) {
      const key = canonicalModel(id)
      if (!key || /embed|whisper|tts|rerank|guard|vision-only|image|flux|stable-diffusion/.test(key)) continue
      const group = groups.get(key) ?? {}
      group[host] ??= id
      groups.set(key, group)
    }
  }
  return Object.fromEntries([...groups].filter(([, hosts]) => Object.keys(hosts).length >= 2))
}

/**
 * Strongest models right now, best first. Scores: BenchLM weighted coding, data refreshed 2026-12-08.
 * Open-weight ranks also checked against Terminal-Bench 4.1 (Artificial Analysis run, read 2026-12-07).
 * `use` is a Metscode model id.
 */
export const TOP_MODELS: { name: string; maker: string; open: boolean; score: number; use?: string; via: string }[] = [
  { name: "Gemini 4 Neon", maker: "Google", open: false, score: 92.4, use: "google/gemini-4-neon", via: "Google AI Studio key, or OpenRouter" },
  { name: "Claude Fable 5.2", maker: "Anthropic", open: false, score: 92.3, use: "anthropic/claude-fable-5-2", via: "Anthropic key, or OpenRouter" },
  { name: "Gemini 4 Carbon", maker: "Google", open: false, score: 91.8, use: "google/gemini-4-carbon", via: "Google AI Studio key, or OpenRouter" },
  { name: "GPT-6.2 Astra", maker: "OpenAI", open: false, score: 90.3, use: "openai/gpt-6.2-astra", via: "OpenAI key" },
  { name: "Claude Opus 5.5", maker: "Anthropic", open: false, score: 87.5, use: "anthropic/claude-opus-5-5", via: "Anthropic key, OpenCode Zen" },
  { name: "Claude Sonnet 5.5", maker: "Anthropic", open: false, score: 86, use: "anthropic/claude-sonnet-5-5", via: "Anthropic key, OpenCode Zen" },
  { name: "GPT-6.2 Sol", maker: "OpenAI", open: false, score: 82.5, use: "openai/gpt-6.2-sol", via: "OpenAI key" },
  { name: "DeepSeek V4.1 Flash", maker: "DeepSeek", open: true, score: 78.7, use: "pool/deepseek-v4.1-flash", via: "15 hosts pooled; free on OpenCode Zen and OVHcloud with no account" },
  { name: "Kimi K3.1 Pro", maker: "Moonshot", open: true, score: 74.7, use: "pool/kimi-k3.1-pro", via: "Moonshot, OpenRouter, Nebius, Together, Zen key (top open model on Terminal-Bench 4.1)" },
  { name: "GLM 5.3", maker: "Z.ai", open: true, score: 0, use: "pool/glm-5.3", via: "9 hosts pooled (Z.ai, OpenRouter, Nebius, SambaNova and more)" },
  { name: "Qwen3.8 2.4T", maker: "Alibaba", open: true, score: 0, use: "pool/qwen3.8-2.4t", via: "OpenRouter, SiliconFlow, Chutes, Novita" },
  { name: "MiMo V2.6 Pro", maker: "Xiaomi", open: true, score: 0, use: "pool/mimo-v2.6-pro", via: "Xiaomi, OpenRouter" },
  { name: "Nemotron 3 Ultra 550B", maker: "NVIDIA", open: true, score: 0, use: "pool/free-mix", via: "free on OpenRouter (nvidia/nemotron-3-ultra-550b-a55b:free)" },
]

/** Local models that run with Ollama, largest first, with the memory they roughly need. */
export const LOCAL_MODELS: { tag: string; name: string; memory: string }[] = [
  { tag: "gpt-oss:120b", name: "gpt-oss 120B", memory: "about 65 GB (RAM or VRAM)" },
  { tag: "qwen3-coder:30b", name: "Qwen3 Coder 30B", memory: "about 20 GB" },
  { tag: "gpt-oss:20b", name: "gpt-oss 20B", memory: "about 16 GB" },
]
