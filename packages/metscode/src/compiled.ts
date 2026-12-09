// True inside the single compiled `metscode` binary (set by the build's `define`).
declare const METSCODE_COMPILED: boolean | undefined
export const COMPILED = typeof METSCODE_COMPILED !== "undefined" && METSCODE_COMPILED

import path from "node:path"
/** How to start Metscode itself: the binary, or the source launcher. */
export function selfCommand(): string[] {
  return COMPILED ? [process.execPath] : ["bash", path.resolve(import.meta.dir, "../bin/metscode")]
}
