// Writes app/assets/catalog.js from the same host, pool and account lists the CLI uses,
// so the Android app and `metscode` always offer the same models and providers.
import { writeFileSync } from "node:fs"
import path from "node:path"
import { ACCOUNTS } from "../../src/accounts.ts"
import { AUTO_CHAIN, POOL_HOSTS, POOLS } from "../../src/catalog.ts"

const hosts = Object.fromEntries(
  Object.entries(POOL_HOSTS).map(([id, h]) => [
    id,
    {
      name: h.name,
      baseURL: h.baseURL,
      env: h.env,
      effort: h.effort,
      ...(h.publicKey ? { publicKey: h.publicKey } : {}),
      ...(h.anonymous ? { anonymous: true } : {}),
      ...(h.env.length ? {} : { keyless: true }),
      ...(/^http:\/\/(127\.0\.0\.1|localhost)/.test(h.baseURL) ? { local: true } : {}),
    },
  ]),
)
const accounts = ACCOUNTS.filter((a) => a.login === "key" || a.login === "none" || a.login === "local").map((a) => ({
  id: a.id,
  name: a.name,
  login: a.login,
  env: a.env,
  url: a.url,
  free: a.free,
  thirdParty: !!a.thirdParty,
  note: a.note,
  kind: a.kind ?? "chat",
}))
const out = { generated: new Date().toISOString().slice(0, 10), chain: AUTO_CHAIN, hosts, pools: POOLS, accounts }
// A script, not JSON: pages opened from the app's files can't fetch() other files, but can load scripts.
const file = path.join(import.meta.dir, "..", "app", "assets", "catalog.js")
writeFileSync(file, `window.METS_CATALOG = ${JSON.stringify(out)}\n`)
console.log(`catalog.js: ${Object.keys(hosts).length} hosts, ${Object.keys(POOLS).length} pools, ${accounts.length} accounts`)
