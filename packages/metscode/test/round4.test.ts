import { describe, expect, test } from "bun:test"
import { assetName, newer } from "../src/update.ts"

describe("update", () => {
  test("version compare", () => {
    expect(newer("0.3.0", "0.4.0")).toBe(true)
    expect(newer("0.4.0", "0.4.0")).toBe(false)
    expect(newer("0.10.0", "0.9.9")).toBe(false)
    expect(newer("v0.3.9", "0.3.10")).toBe(true)
  })
  test("asset names match the release files", () => {
    expect(assetName("linux", "arm64")).toBe("metscode-linux-arm64.gz")
    expect(assetName("darwin", "x64")).toBe("metscode-darwin-x64.gz")
    expect(assetName("win32", "x64")).toBe("metscode-windows-x64.exe.gz")
  })
})
