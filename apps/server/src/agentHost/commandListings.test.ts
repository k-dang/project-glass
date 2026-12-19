import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import { assert, it } from "@effect/vitest"
import { Effect } from "effect"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { commandFingerprint, skillsHash } from "./commandListings"
import type { SkillSource } from "./protocol"

const skill = (contents: string): SkillSource => ({
  name: "team",
  skills: [
    {
      name: "greet",
      files: [
        { path: "SKILL.md", executable: false, contents: new TextEncoder().encode(contents) },
      ],
    },
  ],
})

it("hashes Skill pack contents, not the buffers that carry them", () => {
  assert.equal(skillsHash([skill("hello")]), skillsHash([skill("hello")]))
  assert.notEqual(skillsHash([skill("hello")]), skillsHash([skill("goodbye")]))
  assert.notEqual(skillsHash([skill("hello")]), skillsHash([]))
})

it.live("changes a folder's command fingerprint when a project skill is written", () =>
  Effect.gen(function* () {
    const home = mkdtempSync(join(tmpdir(), "glass-command-home-"))
    const folder = mkdtempSync(join(tmpdir(), "glass-command-folder-"))

    try {
      const before = yield* commandFingerprint("pi", folder, home)
      assert.equal(before, yield* commandFingerprint("pi", folder, home))

      mkdirSync(join(folder, ".agents", "skills", "notes"), { recursive: true })
      writeFileSync(
        join(folder, ".agents", "skills", "notes", "SKILL.md"),
        "---\nname: notes\ndescription: Take notes.\n---\n",
      )
      const after = yield* commandFingerprint("pi", folder, home)

      assert.notEqual(before, after)
      assert.equal(after, yield* commandFingerprint("pi", folder, home))

      const withSkill = after
      const agentDir = process.env["PI_CODING_AGENT_DIR"] ?? join(home, ".pi", "agent")
      mkdirSync(join(agentDir, "extensions"), { recursive: true })
      writeFileSync(join(agentDir, "extensions", "hello.ts"), "export default () => {}\n")
      const withGlobalExtension = yield* commandFingerprint("pi", folder, home)
      assert.notEqual(withSkill, withGlobalExtension)

      mkdirSync(join(folder, ".pi", "extensions"), { recursive: true })
      writeFileSync(join(folder, ".pi", "extensions", "local.ts"), "export default () => {}\n")
      const withProjectExtension = yield* commandFingerprint("pi", folder, home)
      assert.notEqual(withGlobalExtension, withProjectExtension)
      assert.equal(withProjectExtension, yield* commandFingerprint("pi", folder, home))
    } finally {
      rmSync(home, { recursive: true, force: true })
      rmSync(folder, { recursive: true, force: true })
    }
  }).pipe(Effect.provide(NodeFileSystem.layer)),
)
