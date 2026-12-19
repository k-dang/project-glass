import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { test } from "node:test"

const run = (...args: Array<string>) =>
  spawnSync(process.execPath, ["src/cli.ts", ...args], { encoding: "utf8" })

test("prints a greeting", () => {
  assert.equal(run("ada").stdout, "Hello, Ada!")
})

test("falls back to English for an unknown language", () => {
  const { stdout, stderr } = run("ada", "--lang", "xx")
  assert.equal(stdout, "Hello, Ada!")
  assert.match(stderr, /Unknown language: xx/)
})
