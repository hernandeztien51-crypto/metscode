import { expect, test } from "bun:test"
import { rewrite } from "../src/route"

const cf = { mode: "cloudflare" as const, cloudflare: { accountId: "acct", gateway: "gw", token: "t0k" } }

test("cloudflare maps known providers to gateway slugs", () => {
  expect(rewrite(cf, "https://api.deepseek.com/chat/completions")?.url).toBe(
    "https://gateway.ai.cloudflare.com/v1/acct/gw/deepseek/chat/completions",
  )
  expect(rewrite(cf, "https://api.groq.com/openai/v1/chat/completions")?.url).toBe(
    "https://gateway.ai.cloudflare.com/v1/acct/gw/groq/chat/completions",
  )
  expect(rewrite(cf, "https://openrouter.ai/api/v1/chat/completions")?.url).toBe(
    "https://gateway.ai.cloudflare.com/v1/acct/gw/openrouter/chat/completions",
  )
  expect(rewrite(cf, "https://api.openai.com/v1/responses")?.headers).toEqual({ "cf-aig-authorization": "Bearer t0k" })
})

test("cloudflare custom slug and fallback", () => {
  const s = { ...cf, cloudflare: { ...cf.cloudflare, custom: { "api.deepinfra.com": "custom-deepinfra" }, fallback: "worker" as const }, worker: { url: "https://w.example.workers.dev" } }
  expect(rewrite(s, "https://api.deepinfra.com/v1/openai/chat/completions")?.url).toBe(
    "https://gateway.ai.cloudflare.com/v1/acct/gw/custom-deepinfra/v1/openai/chat/completions",
  )
  expect(rewrite(s, "https://api.together.xyz/v1/chat/completions")?.url).toBe(
    "https://w.example.workers.dev/api.together.xyz/v1/chat/completions",
  )
  expect(rewrite(s, "https://github.com/x")).toBeUndefined()
})

test("never routes local traffic", () => {
  expect(rewrite(cf, "http://127.0.0.1:11434/v1/chat/completions")).toBeUndefined()
  expect(rewrite({ mode: "proxy", proxy: { url: "socks5://127.0.0.1:40000" } }, "http://localhost:1234/v1")).toBeUndefined()
})

test("proxy mode keeps the url and sets the proxy", () => {
  const r = rewrite({ mode: "proxy", proxy: { url: "http://127.0.0.1:40000" } }, "https://api.deepseek.com/chat/completions")
  expect(r).toEqual({ url: "https://api.deepseek.com/chat/completions", headers: {}, proxy: "http://127.0.0.1:40000" })
})
