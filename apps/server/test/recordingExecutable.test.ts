import { assert, it } from "@effect/vitest"
import { Effect } from "effect"
import { mkdirSync, writeFileSync } from "node:fs"
import { delimiter, join } from "node:path"
import { fileURLToPath } from "node:url"
import { isolatedHome } from "./harness"
import { recordingExecutable } from "./recordingExecutable"

it.live("pnpm's bundled pi cannot shadow the requested runner", () =>
  Effect.gen(function* () {
    const home = yield* isolatedHome
    const bundled = fileURLToPath(new URL("../node_modules/.bin", import.meta.url))
    const folder = join(home, "user programs")
    mkdirSync(folder)
    const windows = process.platform === "win32"
    const program = join(folder, windows ? "cli.js" : "pi")
    writeFileSync(program, "", { mode: 0o755 })

    if (windows) writeFileSync(join(folder, "pi.cmd"), 'node "%~dp0cli.js" %*')

    assert.strictEqual(recordingExecutable("pi", [bundled, folder].join(delimiter)), program)
    assert.throws(() => recordingExecutable("pi", bundled), /could not find pi/i)
    assert.strictEqual(recordingExecutable(program, bundled), program)

    if (windows) {
      assert.throws(() => recordingExecutable("pi", bundled.toUpperCase()), /could not find pi/i)
      const wrapper = join(folder, "custom.cmd")
      writeFileSync(wrapper, "@echo off\r\npi-real.exe %*")
      assert.throws(() => recordingExecutable(wrapper), /wrapper/i)
    }
  }),
)
