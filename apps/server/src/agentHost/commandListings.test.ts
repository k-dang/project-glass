import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import { assert, it, vi } from "@effect/vitest"
import { Effect, FileSystem } from "effect"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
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

it("hashes skill contents, not the buffers that carry them", () => {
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

it.live(
  "changes a folder's command fingerprint when a configured pi Command source is edited",
  () =>
    Effect.gen(function* () {
      const home = mkdtempSync(join(tmpdir(), "glass-command-home-"))
      const folder = mkdtempSync(join(tmpdir(), "glass-command-folder-"))

      try {
        const agentDir = process.env["PI_CODING_AGENT_DIR"] ?? join(home, ".pi", "agent")
        const custom = join(home, "custom.ts")
        mkdirSync(agentDir, { recursive: true })
        writeFileSync(custom, "export default () => {}\n")
        writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ extensions: [custom] }))

        const beforeConfigured = yield* commandFingerprint("pi", folder, home)
        writeFileSync(custom, "export default () => { /* edited */ }\n")
        const afterConfigured = yield* commandFingerprint("pi", folder, home)
        assert.notEqual(beforeConfigured, afterConfigured)

        const packaged = join(agentDir, "npm", "node_modules", "pi-tools", "extensions")
        mkdirSync(packaged, { recursive: true })
        writeFileSync(
          join(agentDir, "settings.json"),
          JSON.stringify({ packages: ["npm:pi-tools"] }),
        )
        writeFileSync(join(packaged, "hello.ts"), "export default () => {}\n")

        const beforePackage = yield* commandFingerprint("pi", folder, home)
        writeFileSync(join(packaged, "hello.ts"), "export default () => { /* edited */ }\n")
        const afterPackage = yield* commandFingerprint("pi", folder, home)
        assert.notEqual(beforePackage, afterPackage)

        const cloned = join(agentDir, "git", "github.com", "example", "pi-tools", "extensions")
        mkdirSync(cloned, { recursive: true })
        writeFileSync(
          join(agentDir, "settings.json"),
          JSON.stringify({ packages: ["git:github.com/example/pi-tools"] }),
        )
        writeFileSync(join(cloned, "hello.ts"), "export default () => {}\n")

        const beforeGit = yield* commandFingerprint("pi", folder, home)
        writeFileSync(join(cloned, "hello.ts"), "export default () => { /* edited */ }\n")
        const afterGit = yield* commandFingerprint("pi", folder, home)
        assert.notEqual(beforeGit, afterGit)

        const local = join(home, "custom-extension")
        mkdirSync(local, { recursive: true })
        writeFileSync(join(local, "index.ts"), "export default () => {}\n")
        writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ packages: [local] }))

        const beforeLocal = yield* commandFingerprint("pi", folder, home)
        writeFileSync(join(local, "index.ts"), "export default () => { /* edited */ }\n")
        const afterLocal = yield* commandFingerprint("pi", folder, home)
        assert.notEqual(beforeLocal, afterLocal)

        const globbed = join(home, "glob-package")
        mkdirSync(join(globbed, "src"), { recursive: true })
        writeFileSync(
          join(globbed, "package.json"),
          JSON.stringify({ name: "glob-package", pi: { extensions: ["src/cmd-*.ts"] } }),
        )
        writeFileSync(join(globbed, "src", "cmd-one.ts"), "export default () => {}\n")
        writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ packages: [globbed] }))

        const beforeGlob = yield* commandFingerprint("pi", folder, home)
        writeFileSync(join(globbed, "src", "cmd-one.ts"), "export default () => { /* edited */ }\n")
        const afterGlob = yield* commandFingerprint("pi", folder, home)
        assert.notEqual(beforeGlob, afterGlob)
      } finally {
        rmSync(home, { recursive: true, force: true })
        rmSync(folder, { recursive: true, force: true })
      }
    }).pipe(Effect.provide(NodeFileSystem.layer)),
)

it.live("follows linked skill folders into a command fingerprint, stopping at a link loop", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const home = yield* fs.makeTempDirectoryScoped({ prefix: "glass-command-home-" })
    const folder = yield* fs.makeTempDirectoryScoped({ prefix: "glass-command-folder-" })
    const notes = join(home, "shared", "notes")
    const skills = join(folder, ".claude", "skills")
    mkdirSync(notes, { recursive: true })
    mkdirSync(skills, { recursive: true })
    writeFileSync(join(notes, "SKILL.md"), "Take notes.")
    symlinkSync(notes, join(skills, "notes"), "junction")
    symlinkSync(skills, join(notes, "loop"), "junction")

    const before = yield* commandFingerprint("claude-code", folder, home)
    writeFileSync(join(notes, "SKILL.md"), "Take short notes.")

    assert.notEqual(before, yield* commandFingerprint("claude-code", folder, home))
  }).pipe(Effect.provide(NodeFileSystem.layer)),
)

for (const [harness, variable, standard, file] of [
  ["claude-code", "CLAUDE_CONFIG_DIR", ".claude", join("plugins", "installed_plugins.json")],
  ["claude-code", "CLAUDE_CONFIG_DIR", ".claude", join("commands", "mine.md")],
  ["codex", "CODEX_HOME", ".codex", "config.toml"],
] as const)
  it.live(
    `changes a ${harness} command fingerprint when ${file} changes in its config folder`,
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const home = yield* fs.makeTempDirectoryScoped({ prefix: "glass-command-home-" })
        const folder = yield* fs.makeTempDirectoryScoped({ prefix: "glass-command-folder-" })

        for (const configured of [undefined, join(home, "custom-config")]) {
          vi.stubEnv(variable, configured)
          const source = join(configured ?? join(home, standard), file)

          const before = yield* commandFingerprint(harness, folder, home)
          yield* fs.makeDirectory(dirname(source), { recursive: true })
          yield* fs.writeFileString(source, "changed")

          assert.notEqual(before, yield* commandFingerprint(harness, folder, home))
        }
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  )
