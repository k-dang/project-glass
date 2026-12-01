import { assert, it } from "@effect/vitest"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const helper = fileURLToPath(
  new URL("../../../.agents/skills/verify-glass/scripts/glass-verify.ts", import.meta.url),
)

it("loads the verify-glass helper under plain Node", () => {
  const result = spawnSync(process.execPath, [helper, "help"], { encoding: "utf8" })

  assert.strictEqual(result.status, 0, result.stderr)
})

it("defaults GitHub to fake and preserves intentional real selection", async () => {
  const { githubMode } = await import("../../../.agents/skills/verify-glass/scripts/launch-options")
  assert.strictEqual(githubMode(undefined, "real"), "fake")
  assert.strictEqual(githubMode("real", "real"), "real")
  assert.strictEqual(githubMode("fake", "real"), "fake")
  assert.strictEqual(githubMode(undefined, "fake"), "fake")
  assert.strictEqual(githubMode("real", "fake"), "real")
  assert.throws(() => githubMode("fake", "fake"), /brings its own fake GitHub/)
  assert.throws(() => githubMode("invalid", "real"), /--github is real or fake/)
})

it("sets or cancels the next folder pick, refusing what isn't a folder", async () => {
  const { setFolderPick } = await import("../../../.agents/skills/verify-glass/scripts/folder-pick")
  const folder = mkdtempSync(join(tmpdir(), "glass-folder-pick-"))
  const pickFile = join(folder, "folder-pick")
  const file = join(folder, "file.txt")
  writeFileSync(file, "")

  try {
    assert.throws(() => setFolderPick(pickFile, join(folder, "missing"), false), /does not exist/)
    assert.throws(() => setFolderPick(pickFile, file, false), /is not a folder/)
    assert.throws(() => setFolderPick(pickFile, undefined, false), /a folder or --cancel/)
    assert.throws(() => setFolderPick(pickFile, "", false), /a folder or --cancel/)
    assert.throws(() => setFolderPick(pickFile, folder, true), /a folder or --cancel/)
    assert.isFalse(existsSync(pickFile))

    setFolderPick(pickFile, folder, false)
    assert.strictEqual(readFileSync(pickFile, "utf8"), folder)

    setFolderPick(pickFile, undefined, true)
    assert.isFalse(existsSync(pickFile))
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})
