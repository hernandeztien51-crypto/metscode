# Metscode roadmap: what works, what's stubbed

Tested 2026-12-03 to 2026-12-09 in a sandbox that blocks most AI hosts. Live calls ran against local mock servers
that speak each provider's protocol. Nothing here was tested with a real key.

## Works, measured

**Android app (round 8, 0.8.0)**
- A real APK, `com.metscode.app`: chat, agent, accounts, usage and settings, built from the same model and
  host catalog as the desktop app. 43.7 KB download vs 109 MB for the Linux arm64 binary plus about 30 MB of
  Ubuntu under Termux, and one tap to install instead of `pkg`, `proot-distro` and a shell script.
- Built without Android Studio: `javac`, `dx`, its own manifest and resource writer, zip alignment and a v2
  signature. Checked with androguard; the binary layout matches an APK made by Google's tools.
- Same routing as the CLI, in the app: failover across hosts, fastest host first, saved answers for a day,
  a host that says its quota is used up is set aside. 13 tests; 21 JVM checks for the Java network and file
  code. In a phone-size headless browser on mocks: a busy host was skipped, a repeat question in a new chat came
  back with no request, the agent wrote a file and ran a command after Allow.
- Found and fixed on the way: Stop could hang on a streaming reply, deleting "." would have emptied the agent's
  folder, the agent's last answer went to an old bubble, an empty bubble and a stray cursor, Auto listed twice.
- Not yet run on a phone or emulator, and no real provider was called. The agent's shell is Android's toybox.

**Faster, cheaper, fixes itself (round 7, 0.7.0)**
- Fastest first: among hosts that serve the same model, the next request goes to the one that has answered
  fastest (a running average, shared across processes in `speed.json`). Untried hosts get one request so they're
  measured. On mocks (900, 400 and 150 ms) listed slowest first, 20 requests: 18.0 s and 20 calls to the slow
  host in listed order; 4.0 s and 1 call to the slow host fastest-first. Hosts in `free-mix` keep their order,
  since that order is "best free model first", and `most-left` pools aren't reordered.
- Answer cache: the same finished text request is answered from disk for a day. Same 10 requests twice: 10 host
  calls instead of 20; the repeat pass took 1 ms instead of 1.5 s. Tool-call answers and unfinished answers are
  never kept; streaming answers replay as a stream. The key includes the pool's host list, so a config change
  doesn't reuse old answers.
- `metscode doctor` now fixes things itself: writes a missing config, saves a broken one aside and writes a
  fresh one, adds pools that are new in this version, prunes old answers, finds local servers and looks at every
  `pool/auto` route. Tested on an empty config, a broken config and a healthy one; with a stand-in Ollama it
  reported "1 of 76 routes answer right now" (the sandbox blocks the cloud hosts) and named Ollama as next.
- After `metscode update`, the first start refreshes the generated pools by itself (your own providers stay).
- 32 tests pass (7 new).

**Termux, GitHub, updates (round 4, 0.4.0)**
- `install.sh` finds Termux, installs `proot-distro`, sets up Ubuntu once, copies Metscode in and writes a
  `metscode` command that runs it there with your Termux home shared and your API keys passed through.
  Tested with stand-ins for `pkg` and `proot-distro` on Linux x64; not run on a real phone. The Linux arm64
  binary needs only glibc 2.17, which Ubuntu has.
- Every install checks the binary against `SHA256SUMS`; a bad checksum stops the install.
- `metscode update [--check]` reads the release's `VERSION`, downloads the binary for your system, checks its
  SHA-256 and swaps it in. On a mock release: updated when newer, refused on a missing checksum, did nothing
  when up to date. A private repo works through a signed-in `gh`. 2 tests.
- Web chat streams: each part of the answer shows as soon as the model finishes it (`/api/chat/stream`).
  On mocks: first text and the final answer arrived on one stream in 3.2 s.
- `--version` no longer runs first-time setup.

**One command (round 3)**
- One self-contained binary per platform, built for Linux x64 and arm64, macOS arm64 and x64, Windows x64.
  Only Linux x64 was run here: `--version` in 0.11 s; a pooled request with one failing host took 1.4 s
  compiled vs 4.3 s from source (3x faster start).
- First start writes the config by itself; `install.sh` / `install.ps1` install the one file.

**Accounts, usage, free (round 3)**
- `accounts connect` saved a pasted key to `keys.json` with mode 600, loaded it on the next start, showed the
  account as connected, and `accounts remove` deleted it. Shell variables win over saved keys. 3 tests.
- Usage: after one pooled request, `metscode usage` showed both mock hosts, the 429 on the bad host, and
  "requests 990 of 1000 left, resets in 12s" from the rate-limit headers, plus a per-pool total.
  Fixed on the way: usage written just before exit was lost.

**Team mode (round 3)**: debate, review, delegate and chat each ran end to end through the real
`metscode run`, about 4 s per turn from source on mocks (mostly start-up). Review stops on APPROVED. 2 tests.

**Studio (round 3)**: on mock hosts, an image (Pollinations protocol), a video (fal's queue protocol with
polling) and a 3-shot reel: each shot started from the last frame of the one before (ffmpeg), and the 3 clips
were joined into one 3-second video. A start frame switches fal's model to its image-to-video version.

**Web page (round 3)**: `metscode web` served the page; the state API listed models, 31 accounts, usage and
the gallery; chat answered and kept the same session on a second message; saving a key worked and an unknown
key name was refused; studio made an image. Without the token: 401. With a foreign Host header: 421.

**More ways in (round 6)**: `pool/auto` went from 47 routes on 20 providers to 74 routes on 28 providers, and
from 7 to 10 routes that need no account. New pools: Kimi K3.1 Pro (top open model on Terminal-Bench 4.1),
GLM 5.3, Qwen3.8 2.4T, MiMo V2.6 Pro; DeepSeek V4.1 Flash gained Scaleway and OVHcloud. New free routes:
OVHcloud's no-key tier, SambaNova's free tier, OpenRouter's free Nemotron 3 Ultra 550B and Gemma 4 31B.
End to end with no keys and no internet (every cloud host refused), three `metscode run -m pool/auto` runs
answered from a stand-in Ollama's largest model: 7.5 s, then 4.2 s and 4.3 s once the unreachable hosts were
set aside. Ids and URLs come from the model catalog bundled with opencode; Nebius's URL moved to Token Factory.

**Never stuck (round 5)**: three separate `metscode run -m pool/big` processes on mocks, where the first
host answered 429 with a one-hour retry and the pool fell back to the next model. All three answered, in about
5 s each (start-up included). The 429 host was called once in total, not once per process, because the
wait is shared in `bench.json`. `metscode usage` listed it as waiting, "back in 1 min". Rate-limit
headers in seconds, milliseconds, "1m30s", Unix time and HTTP dates are all read. "Most left first" ordering
picked the host with more requests left. OpenCode Zen's free models are now pool hosts too.

**Installer errors (round 5)**: on a failed download it checks GitHub and says which case it is: private repo
(make it public, or use `gh`), no release yet (Actions > release > Run workflow), or still building.
Tested with a fake curl for each case.

**Earlier rounds**: DeepSeek pool failover (no added time over a healthy host; plain opencode took 91 s on a
dead host), pools for every shared model, effort levels, Cloudflare Worker routing, agents (real OpenCode CLI),
themes, connectors, projects, Termux install, self-update, streaming.

## Not tested here, or partly done

- **Real hosts**: no live call worked from the sandbox. Base URLs and model ids were checked against
  docs pages read on 2026-12-03 for OpenCode Zen, DeepSeek, OpenRouter free models, Groq, Pollinations and
  Qoder. Model ids for the new Kimi, GLM and DeepSeek V4 Pro pools on third-party hosts, and the studio's
  default models on fal, Replicate and Google, follow each host's naming but weren't confirmed.
  `metscode providers refresh` with your keys corrects pool ids from the live lists.
- **macOS and Windows binaries**: built, not run. The macOS ones aren't code-signed, so `install.sh`
  clears the quarantine flag; Windows SmartScreen may ask once.
- **Hosted download**: binaries are on the GitHub release. The plain `curl … | sh` line works only once the
  repo is public; while it's private, use the `gh api …` line in the README.
- **Termux on a real phone**: not run here. If proot-distro is old, `--work-dir` may be missing; `pkg upgrade` fixes it.
- **Top-model scores** are from BenchLM's page refreshed 2026-12-08. GLM 5.3, Qwen3.8 and MiMo have no BenchLM
  score there yet.
- **OVHcloud's no-key tier**: its docs list the anonymous limit, but another line says every request needs a
  key. If OVHcloud refuses, Metscode sets it aside for 15 minutes and moves on.
- **Web page**: replies stream part by part, not word by word (opencode's `run` reports finished parts). Browser sign-ins (Copilot, Qoder) still run from
  the terminal; the page shows the command.
- **Freebuff**: launched as-is only. It has no headless mode or API, so it can't be a model or a team member.
- **Qoder**: needs your `qoder login` or a personal access token.
- **Quota left** shows only for hosts that send rate-limit headers (OpenAI-style, Groq, Cerebras, Anthropic).
  A host that sends none is only skipped after a 429, for its retry-after or one minute.
- **Newer models**: live model lists couldn't be read from the sandbox, so new pool entries come from the
  model list bundled with opencode (OpenCode Zen's free models). `metscode providers refresh` adds the rest.

## Not built, on purpose

- No IP rotation, and nothing to use OpenCode's, Qoder's or anyone's paid models without the account or key
  they require, or to stretch a free tier past its limits. Routing is your own traffic through your own Cloudflare.
- No reverse-engineered or private endpoints, no reused sessions or tokens, no unofficial Freebuff toolkits.
- No account creation or terms accepted on your behalf.
- Third-party keyless services are limited to ones with public docs and terms that name the model they serve.
  LLM7 was left out because its terms and model source couldn't be confirmed.
- The studio is Metscode's own design; it doesn't copy any other app's name, look or presets.

## Next

- One run with real keys to fix any host URL or model id that's off.
- Answer caching for repeated requests (not built yet).
- A browser sign-in button in the web page.
- A build made for Android itself, so Termux wouldn't need Ubuntu (Bun has no Android build yet).
- A TUI screen for accounts, pool order and route.
