import { assert, it } from "@effect/vitest"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { onTestFinished } from "vite-plus/test"
import { startDemoWorkspace } from "./demoWorkspace"

it("says why the demo's services stopped, leaving out earlier starts and log events", async () => {
  const home = mkdtempSync(join(tmpdir(), "glass-demo-start-"))
  const logFile = join(home, "services.log")
  writeFileSync(logFile, "an earlier start\n")
  writeFileSync(
    join(home, "serveDemoWorkspace.mjs"),
    `console.log('{"at":"now","message":"Stopped"}')
     console.error("Error: the port is taken")
     process.exit(3)`,
  )

  onTestFinished(() => rmSync(home, { recursive: true, force: true }))

  const failure = await startDemoWorkspace(home, "empty", {
    logFile,
    build: { demo: home, server: home },
  }).then(
    () => undefined,
    (error: Error) => error.message,
  )

  assert.strictEqual(
    failure,
    `Could not start the empty demo: its services stopped with exit code 3. See ${logFile}\nError: the port is taken`,
  )
})
