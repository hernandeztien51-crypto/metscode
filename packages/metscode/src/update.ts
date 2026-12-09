// `metscode update`: replace this binary with the newest GitHub release, after checking its SHA-256.
// Works for a public repo with plain HTTPS, and for a private one through a signed-in `gh` CLI.
import { createHash } from "node:crypto"
import { chmodSync, existsSync, renameSync, rmSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"

import { COMPILED } from "./compiled.ts"

declare const OPENCODE_VERSION: string | undefined
export const VERSION = typeof OPENCODE_VERSION !== "undefined" ? OPENCODE_VERSION : "dev"
export const REPO = process.env.METSCODE_REPO || "hernandeztien51-crypto/metscode"
const base = () => (process.env.METSCODE_DOWNLOAD || `https://github.com/${REPO}/releases/latest/download`).replace(/\/$/, "")

export function assetName(platform = process.platform, arch = process.arch) {
  const os_ = platform === "win32" ? "windows" : platform
  const a = arch === "x64" ? "x64" : arch === "arm64" ? "arm64" : arch
  return `metscode-${os_}-${a}${platform === "win32" ? ".exe" : ""}.gz`
}

/** Compare dotted versions; true when b is newer than a. */
export function newer(a: string, b: string) {
  const p = (v: string) => v.replace(/^v/, "").split(/[.-]/).map((x) => Number.parseInt(x, 10) || 0)
  const [x, y] = [p(a), p(b)]
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((y[i] ?? 0) !== (x[i] ?? 0)) return (y[i] ?? 0) > (x[i] ?? 0)
  return false
}

async function get(file: string): Promise<Uint8Array> {
  try {
    const r = await fetch(`${base()}/${file}`, { redirect: "follow" })
    if (r.ok) return new Uint8Array(await r.arrayBuffer())
  } catch {}
  if (!process.env.METSCODE_DOWNLOAD && Bun.which("gh")) {
    const dir = path.join(os.tmpdir(), `metscode-update-${process.pid}`)
    const p = Bun.spawnSync(["gh", "release", "download", "-R", REPO, "-p", file, "-D", dir, "--clobber"], { stderr: "pipe" })
    const f = path.join(dir, file)
    if (p.exitCode === 0 && existsSync(f)) {
      const data = new Uint8Array(await Bun.file(f).arrayBuffer())
      rmSync(dir, { recursive: true, force: true })
      return data
    }
  }
  throw new Error(`couldn't download ${file} from ${base()} (a private repo needs 'gh auth login')`)
}

export async function updateCmd(args: string[]) {
  const check = args.includes("--check")
  const force = args.includes("--force")
  let latest: string
  try {
    latest = new TextDecoder().decode(await get("VERSION")).trim()
  } catch (e) {
    console.error(`metscode update: ${(e as Error).message}`)
    process.exitCode = 1
    return
  }
  if (!force && !newer(VERSION, latest)) {
    console.log(`Metscode ${VERSION} is up to date (latest ${latest}).`)
    return
  }
  console.log(`Metscode ${latest} is available (you have ${VERSION}).`)
  if (check) return
  if (!COMPILED && !process.env.METSCODE_UPDATE_TARGET) {
    console.log("You're running from source: pull the repo instead (git pull).")
    return
  }
  const name = assetName()
  const [gz, sums] = await Promise.all([get(name), get("SHA256SUMS")])
  const want = new TextDecoder()
    .decode(sums)
    .split("\n")
    .map((l) => l.trim().split(/\s+\*?/))
    .find(([, n]) => n === name)?.[0]
  const got = createHash("sha256").update(gz).digest("hex")
  if (!want || want !== got) {
    console.error(`metscode update: checksum ${want ? "mismatch" : "missing"} for ${name}; nothing changed.`)
    process.exitCode = 1
    return
  }
  const target = process.env.METSCODE_UPDATE_TARGET || process.execPath
  const fresh = `${target}.new`
  writeFileSync(fresh, Bun.gunzipSync(gz))
  chmodSync(fresh, 0o755)
  if (process.platform === "win32") {
    // A running .exe can't be overwritten, but it can be renamed out of the way.
    rmSync(`${target}.old`, { force: true })
    renameSync(target, `${target}.old`)
  }
  renameSync(fresh, target)
  console.log(`Updated to Metscode ${latest} (checksum OK): ${target}`)
}
