import { assert, it } from "@effect/vitest"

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
