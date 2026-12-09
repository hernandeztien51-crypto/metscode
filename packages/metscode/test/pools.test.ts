import { expect, test } from "bun:test"
import { AUTO_CHAIN, autoPools, canonicalModel, POOLS, POOL_HOSTS } from "../src/catalog"

test("same model from different hosts lines up", () => {
  const ids = ["meta-llama/Llama-3.3-70B-Instruct-Turbo", "accounts/fireworks/models/llama-v3p3-70b-instruct", "meta-llama/llama-3.3-70b-instruct", "Meta-Llama-3.3-70B-Instruct", "meta/llama-3.3-70b-instruct"]
  expect(new Set(ids.map(canonicalModel))).toEqual(new Set(["llama-3.3-70b"]))
  expect(canonicalModel("openai/gpt-oss-120b")).toBe(canonicalModel("accounts/fireworks/models/gpt-oss-120b"))
  expect(canonicalModel("zai-org/GLM-4.6")).toBe(canonicalModel("accounts/fireworks/models/glm-4p6"))
})

test("auto pools keep only models with two or more hosts", () => {
  const pools = autoPools({ groq: ["openai/gpt-oss-120b", "whisper-large-v3"], together: ["openai/gpt-oss-120b", "only-here"], fireworks: ["accounts/fireworks/models/gpt-oss-120b"] })
  expect(Object.keys(pools)).toEqual(["gpt-oss-120b"])
  expect(Object.keys(pools["gpt-oss-120b"]).sort()).toEqual(["fireworks", "groq", "together"])
})

test("every starter pool host has connection details", () => {
  for (const [model, def] of Object.entries(POOLS)) {
    if (model === "auto") continue // its hosts come from AUTO_CHAIN
    expect(Object.keys(def.hosts).length).toBeGreaterThanOrEqual(2)
    for (const host of Object.keys(def.hosts)) expect(POOL_HOSTS[host.split("#")[0]], `${model}: ${host}`).toBeDefined()
  }
  for (const id of AUTO_CHAIN) expect(POOLS[id], id).toBeDefined()
})
