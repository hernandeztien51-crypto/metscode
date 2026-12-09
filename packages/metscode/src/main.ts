// Entry of the single `metscode` binary (and of `bin/metscode` from source).
// Metscode commands run here; everything else runs opencode in this same process,
// with Metscode's routing and providers installed first.
import os from "node:os"
import path from "node:path"

import { COMPILED } from "./compiled.ts"

const configDir =
  process.env.OPENCODE_CONFIG_DIR ?? path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "metscode")
process.env.METSCODE_ROUTE_FILE ??= path.join(configDir, "route.json")
process.env.OPENCODE_CLI_NAME = "metscode"

;(await import("./accounts.ts")).loadKeys() // keys saved with `metscode accounts`
await import("./route.ts") // installs routing and registers Metscode's providers
const cli = await import("./cli.ts")
const argv = process.argv.slice(2)

// From source the opencode UI needs Bun's JSX preload, so the launcher starts it as a child; the
// compiled binary has everything built in and runs it here.
if (COMPILED && (process.env.METSCODE_INNER === "1" || !cli.isMetscodeCommand(argv[0]))) {
  await cli.firstRun(argv[0])
  await import("../../cli/src/index.ts")
} else {
  await cli.main(argv)
}
