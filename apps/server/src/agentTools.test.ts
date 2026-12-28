import { assert, it } from "@effect/vitest"
import { codexReviewLimits, codexTaskLimits } from "./agentTools"

it("gives a Codex task no environment and a read-only sandbox, for a Codex that ignores the switched-off features", () => {
  const limits = codexTaskLimits([])

  assert.isEmpty(limits.environments)
  assert.strictEqual(limits.sandbox, "read-only")
})

it("switches off a Codex task's shell and image tools, for a Codex that ignores the empty environments", () => {
  assert.deepInclude(codexTaskLimits([]).config.features, {
    shell_tool: false,
    unified_exec: false,
    view_image: false,
  })
})

it("starts a Codex review read-only, or Codex would trust the checkout and run what the PR's .codex/config.toml names", () => {
  assert.strictEqual(codexReviewLimits([], "/checkout").sandbox, "read-only")
})

it("marks a Codex review's checkout untrusted, or a worktree of a trusted clone would run what the PR's .codex/config.toml names", () => {
  assert.strictEqual(
    codexReviewLimits([], "/checkout").config.projects["/checkout"]?.trust_level,
    "untrusted",
  )
})
