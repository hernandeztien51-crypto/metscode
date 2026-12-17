# Metscode

Metscode is opencode (sst/opencode v2.4.4, MIT) with many more providers, pooled models, effort levels,
an Accounts screen, a web page, models that talk to each other, an image and video studio,
Cloudflare routing, five opencode-family agents, its own themes, connectors and projects.
There is no Metscode account.

## Android app

[Download metscode.apk](https://github.com/hernandeztien51-crypto/metscode/raw/main/packages/metscode/android/metscode.apk)
(about 44 KB, Android 8.0 or newer). Open it on your phone and allow installs from your browser or file app
when Android asks. Chat with pooled free models, an agent that edits files and runs commands in its own folder,
accounts, usage and settings, with no Termux needed. Details and what was tested:
[packages/metscode/android](packages/metscode/android/README.md).

## Install: one command

Linux, macOS and Android (Termux):

```bash
curl -fsSL https://raw.githubusercontent.com/hernandeztien51-crypto/metscode/main/install.sh | sh
```

Windows (PowerShell):

```powershell
irm https://raw.githubusercontent.com/hernandeztien51-crypto/metscode/main/install.ps1 | iex
```

Then run `metscode`; the first start sets everything up. `metscode update` gets the newest release later.
The binary is self-contained: no Bun, Node or npm needed. Each download is checked against `SHA256SUMS`.

If the download fails, the installer says why: the repo is still private, there's no release yet, or the
release is still building.

**While the repo is private** those links need a GitHub sign-in, so use the GitHub CLI instead
(`pkg install gh` on Termux, then `gh auth login` once):

```bash
gh api repos/hernandeztien51-crypto/metscode/contents/install.sh -H "Accept: application/vnd.github.raw" | sh
```

**Termux**: Android can't run normal Linux programs directly, so the installer sets up a small Ubuntu with
Termux's own `proot-distro` (about 30 MB, once), puts Metscode inside it and adds a `metscode` command to
Termux. Your Termux home is shared, so projects, keys and settings are the same files. Needs a 64-bit phone.

From source instead: `bun install`, then `packages/metscode/bin/metscode` (needs Bun 1.4+).

## Free, with no account

- **OpenCode Zen free models**, built in: `opencode/deepseek-v4.1-flash-free` (the top open-weight coding model
  right now), `opencode/big-pickle` and others.
- **OVHcloud AI Endpoints** with no key: DeepSeek V4.1 Flash and gpt-oss-120b, 2 requests a minute per IP per
  model (OVHcloud's documented anonymous tier).
- **Pollinations**, third-party keyless: `pollinations/gpt-oss-20b` for chat, FLUX for images. No signup;
  one request at a time per IP; **your prompts go to Pollinations**.
- **Ollama, LM Studio, vLLM, llama.cpp, Jan** on your own computer.

`metscode free` lists everything free, with each plan's limits.

## Never stuck: `pool/auto`

Pick `pool/auto` (it's the default in the web page) and Metscode answers with the best model you can reach
right now: Kimi K3.1 Pro, GLM 5.3, DeepSeek V4 Pro, Qwen3.8 2.4T, MiMo V2.6 Pro, DeepSeek V4.1 Flash, then a
mix of free models (OpenCode Zen, OpenRouter's free Nemotron 3 Ultra 550B and Gemma 4, Groq, Cerebras, SambaNova,
NVIDIA, OVHcloud, Pollinations), then whatever model you have installed in Ollama or LM Studio. That's 74 routes
across 28 providers; 10 of them need no account at all.

- **Waits for each host's own reset.** When a host says you've used today's free requests (a 429, or
  rate-limit headers that hit 0), Metscode skips it until the time it gave and uses your next host. Every
  `metscode` you run shares that list, so a host that's out isn't tried again by each new process.
- **Most left first**: set `"strategy": "most-left"` on a pool and it starts with the host that has the most
  requests left today.
- **Your own computer last**: Ollama and LM Studio are set to "auto", so Metscode uses the largest chat model you
  have installed. With no internet at all, `pool/auto` still answers from it.
- **Fastest first.** Metscode times every answer and, among hosts serving the same model, sends the next request
  to the one that answered fastest (each new host gets one try so it's measured). The timings are shared by every
  `metscode` you run. On mock hosts (900 ms, 400 ms, 150 ms) listed slowest first, 20 requests took 18.0 s in
  your listed order and 4.0 s fastest-first. Turn it off with `"fastestFirst": false` in the pool's settings.
- **The same question twice costs nothing.** A finished text answer is kept on your computer for a day; asking
  exactly the same thing again (same model, same conversation, same settings) answers from it in about 1 ms and
  uses none of your quota. Answers that call tools are never reused. Turn it off with `"cache": false` or
  `METSCODE_NO_CACHE=1`.
- `metscode usage` shows what's left per host and which hosts are waiting for their reset, and when.
- Paid hosts are used only where you've added that host's key. An OpenRouter key with credits pays for
  OpenRouter's paid models; with no credits, only its free ones answer.

Every request still goes to a host you connected (or a free model that needs no account) under that host's
own limits. Connecting more free accounts with `metscode accounts` is what raises the total; Metscode doesn't
get around any host's limits.

## Accounts: one screen

`metscode accounts` (or the Accounts tab in `metscode web`) lists 37 providers, free plans first, with what
each free plan gives and how much you have left today. `metscode accounts connect groq`:

1. opens the provider's own key page in your browser,
2. you sign in there and make a key,
3. you paste it (hidden as you type). It's saved only on your computer (`~/.config/metscode/keys.json`, readable only by you).

GitHub Copilot uses its own browser sign-in, Qoder uses `qoder login` (or a personal access token),
Freebuff signs in inside Freebuff. You always do the signing in; Metscode never makes accounts or accepts terms for you.

## Commands

| Command | What it does |
|---|---|
| `metscode` | The app, in the current folder. |
| `metscode run "…" -m provider/model#high` | One-shot prompt. Effort: `off`, `low`, `medium`, `high`, `max`, translated per host. |
| `metscode web [--port 4141]` | Metscode in your browser: Chat, Models, Accounts, Usage, Studio, Team. Local only by default. |
| `metscode accounts [connect\|remove <id>]` | Connect each provider's own plan. |
| `metscode free` | Everything free: no account, local, free plans, agents. |
| `metscode best` | Strongest models now (BenchLM coding scores, 2026-12-08), cloud and local, with the id to use. |
| `metscode usage` | Requests today and quota left, per host and per pool, read from each host's rate-limit headers. |
| `metscode team debate\|review\|delegate\|chat "task" --models a,b` | Models talking to models: argue then a verdict; write then review until approved; split, work in parallel, merge; group chat. Any model, pool or agent can be a member. |
| `metscode studio image\|video\|reel\|gallery` | Images, video and multi-shot reels from any connected provider, with 10 style presets and 14 camera moves. A reel chains each shot from the last frame of the one before and joins them (needs ffmpeg). |
| `metscode doctor [--offline]` | Checks everything and fixes what it can by itself: writes a missing config, saves a broken one aside and writes a fresh one, adds new pools after an update (your own providers are kept), clears old cached answers, finds Ollama, LM Studio and llama.cpp, and looks at every `pool/auto` route to show how many answer right now and where your next request goes. If a host turns your key down, it offers to replace it on the spot. |
| `metscode update [--check]` | Replace Metscode with the newest GitHub release, after checking its SHA-256. |
| `metscode pool [model\|order a,b]` | **Pooled models**: one model served by many hosts is one entry, `pool/<model>`. 15 starters, including DeepSeek V4.1 Flash (12 hosts), DeepSeek V4 Pro, Kimi K2.6, GLM 5.2 and `free-mix` (the best free model on each of your free accounts). A host that errors sits out 60 s and the next one answers. |
| `metscode providers [refresh]` | 29 built in, 28 extra hosts, 15 pools, 5 agents. `refresh` asks your hosts for their live model lists and pools every model two or more share. |
| `metscode route cloudflare\|worker\|warp\|proxy\|off\|status` | Your model traffic through your own Cloudflare AI Gateway, Worker or WARP. |
| `metscode agents` | OpenCode, Kilo, Crush, Qoder and Codebuff, picked like a model: `-m agent-qoder/default`. |
| `metscode freebuff`, `metscode qoder` | Launch those apps as they are. |
| `metscode theme use\|new\|from-image`, `connectors`, `projects`, `open` | Themes, MCP connectors, named projects. |

Everything else (`serve`, `mcp`, `auth`, `models`, `session`…) is opencode's own CLI.

## Studio providers

| Provider | Makes | Needs |
|---|---|---|
| Pollinations (third-party keyless) | images | nothing |
| Stable Diffusion WebUI / Forge (local) | images | runs on your computer |
| fal | images, video (FLUX, Kling and more) | `FAL_KEY` |
| Replicate | images, video | `REPLICATE_API_TOKEN` |
| OpenAI | images, Sora video | `OPENAI_API_KEY` |
| Google | Imagen, Veo | `GEMINI_API_KEY` |
| Together | FLUX images | `TOGETHER_API_KEY` |

Pictures and clips go to `~/.local/share/metscode/studio/`, with a gallery page (`metscode studio gallery open`).

## Web page

`metscode web` serves the page on `127.0.0.1:4141` and opens it. Chat replies appear as the model works. The link carries a one-time token; other
websites can't reach it. To run it on your own server: `metscode web --host 0.0.0.0 --token <long secret>`
behind HTTPS (for example a Cloudflare Tunnel). It uses the keys of the machine it runs on, so only you should have the token.

## Where things live

`~/.config/metscode/`: `metscode.json`, `keys.json`, `route.json`, `projects.json`, `themes/`.
`~/.local/share/metscode/`: `usage.json`, `studio/`. Metscode's own code is in `packages/metscode/`.

## Credit and license

Metscode is built on [opencode](https://github.com/sst/opencode) by SST (v2.4.4, commit `1a8580d7`),
used under the MIT License; see `LICENSE` and `NOTICE`. opencode's own README is kept as `README.opencode.md`.
Metscode is not made or endorsed by the opencode team. Metscode's own code is in `packages/metscode/`.
