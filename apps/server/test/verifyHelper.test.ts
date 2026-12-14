import { assert, it } from "@effect/vitest"

it("defaults GitHub to fake and preserves intentional real selection", async () => {
  const { githubMode } = await import("../../../.agents/skills/verify-glass/scripts/launch-options")
  assert.strictEqual(githubMode(undefined, false), "fake")
  assert.strictEqual(githubMode("real", false), "real")
  assert.strictEqual(githubMode("fake", false), "fake")
  assert.strictEqual(githubMode(undefined, true), "fake")
  assert.throws(() => githubMode("real", true), /brings its own fake GitHub/)
  assert.throws(() => githubMode("fake", true), /brings its own fake GitHub/)
  assert.throws(() => githubMode("invalid", false), /--github is real or fake/)
})
