import { assert, it } from "@effect/vitest"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { onTestFinished } from "vite-plus/test"
import { addDemoWorktree, demoBranchIn, switchToNewBranch } from "./demoWorktrees"
import { gitIn, seedClone } from "./gitRepositories"

it("writes a worktree git accepts as clean and on its branch", () => {
  const home = mkdtempSync(join(tmpdir(), "glass-demo-worktree-"))
  onTestFinished(() => rmSync(home, { recursive: true, force: true }))

  const { checkout, main } = seedClone(home, "octo-org", "hello-world")
  const folder = join(home, "worktrees", "agent", "12345678")

  addDemoWorktree(checkout, folder, "demo/first")

  assert.strictEqual(gitIn(folder, "status", "--porcelain=v2", "--branch").split("\n").length, 2)
  assert.strictEqual(gitIn(folder, "branch", "--show-current"), "demo/first")
  assert.strictEqual(gitIn(folder, "rev-parse", "HEAD"), main)
  assert.include(gitIn(checkout, "worktree", "list"), "[demo/first]")

  switchToNewBranch(folder, "second")

  assert.strictEqual(demoBranchIn(folder), "second")
  assert.strictEqual(gitIn(folder, "branch", "--show-current"), "second")
  assert.strictEqual(gitIn(folder, "status", "--porcelain"), "")
})
