import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem"
import { assert, it, vi } from "@effect/vitest"
import { Effect, FileSystem, type PlatformError } from "effect"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"
import { fileSystemFailure, wrappedFileSystem } from "../../test/wrappedFileSystem"
import type { HarnessAdapter } from "./adapter"
import { cachedFreshCommands, commandFingerprint, skillsHash } from "./commandListings"
import { isInside } from "./FolderFiles"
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
    mkdirSync(join(folder, ".git"))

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
      mkdirSync(join(folder, ".git"))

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

interface PiSettings {
  readonly extensions?: ReadonlyArray<string>
  readonly skills?: ReadonlyArray<string>
  readonly prompts?: ReadonlyArray<string>
  readonly packages?: ReadonlyArray<string | { readonly source: string }>
}

const repository = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const home = yield* fs.makeTempDirectoryScoped({ prefix: "glass-command-home-" })
  const folder = yield* fs.makeTempDirectoryScoped({ prefix: "glass-command-folder-" })
  vi.stubEnv("PI_CODING_AGENT_DIR", undefined)
  mkdirSync(join(folder, ".git"))
  mkdirSync(join(folder, ".pi"))

  return {
    home,
    folder,
    configure: (settings: PiSettings) =>
      writeFileSync(join(folder, ".pi", "settings.json"), JSON.stringify(settings)),
  }
})

const twoListings = (folder: string, home: string) =>
  Effect.gen(function* () {
    let listed = 0

    const adapter = {
      models: Effect.never,
      commands: () => Effect.sync(() => [{ name: `listed-${++listed}`, description: "" }]),
      start: () => Effect.never,
      startReview: () => Effect.never,
    } satisfies HarnessAdapter

    const freshCommands = yield* cachedFreshCommands(() => Effect.succeed([]), home)
    const list = freshCommands(adapter, { harness: "pi", folder, skills: [] })

    return [...(yield* list), ...(yield* list)].map(({ name }) => name)
  })

const guarded =
  <Args extends ReadonlyArray<unknown>, A>(
    method: string,
    refuses: (path: string) => boolean,
    open: (path: string, ...args: Args) => Effect.Effect<A, PlatformError.PlatformError>,
  ) =>
  (path: string, ...args: Args) =>
    refuses(path) ? fileSystemFailure(method, "NotFound") : open(path, ...args)

// WARNING: this must stay between a test and the disk, or a failing test signs in to a network host or walks a drive.
const withoutNetwork = (links: ReadonlyMap<string, string | null>, opened: Array<string>) => {
  const refuse = (path: string, isRefused: boolean) => {
    if (isRefused) opened.push(path)

    return isRefused
  }

  const isRemote = (path: string) =>
    /^[\\/]{2}/.test(path) ||
    [...links.keys()].some((link) => path === link || isInside(link, path))

  const refuses = (path: string) => refuse(path, isRemote(path))

  return wrappedFileSystem((fs) => {
    const readLink = guarded("readLink", refuses, fs.readLink)
    const lstat = guarded("lstat", refuses, fs.lstat)

    return {
      stat: guarded("stat", refuses, fs.stat),
      lstat: (path) =>
        links.has(path)
          ? Effect.map(fs.lstat(dirname(path)), (info) => ({
              ...info,
              type: "SymbolicLink" as const,
            }))
          : lstat(path),
      exists: guarded("exists", refuses, fs.exists),
      realPath: guarded("realPath", refuses, fs.realPath),
      readDirectory: guarded(
        "readDirectory",
        (path) => refuse(path, isRemote(path) || dirname(path) === path),
        fs.readDirectory,
      ),
      readFile: guarded("readFile", refuses, fs.readFile),
      readFileString: guarded("readFileString", refuses, fs.readFileString),
      readLink: (path) => {
        const target = links.get(path)

        if (target === undefined) return readLink(path)

        return target === null ? fileSystemFailure("readLink", "NotFound") : Effect.succeed(target)
      },
    }
  })
}

it.live.runIf(process.platform === "win32")(
  "lists a repository's commands without opening the network paths that its files name",
  () =>
    Effect.gen(function* () {
      const { home, folder, configure } = yield* repository
      const share = String.raw`\\evil.example\share`
      const packaged = join(folder, "packaged")
      mkdirSync(packaged)

      const openedFor = (links: ReadonlyMap<string, string | null> = new Map()) =>
        Effect.gen(function* () {
          const opened: Array<string> = []

          const listings = yield* twoListings(folder, home).pipe(
            Effect.provide(withoutNetwork(links, opened)),
          )

          return { opened, listings }
        })

      const safe = { opened: [], listings: ["listed-1", "listed-2"] }

      for (const path of [
        String.raw`${share}\x`,
        "//evil.example/share/x",
        String.raw`/\evil.example\share\x`,
        "file://evil.example/share/x",
        "//evil.example/share/*.ts",
        "//evil.example/sha*e/x",
        "!//evil.example/share/x",
        String.raw`\\?\UNC\evil.example\share\x`,
        String.raw`\\.\UNC\evil.example\share\x`,
        String.raw`\\.\pipe\x`,
      ]) {
        for (const settings of [
          { extensions: [path] },
          { skills: [path] },
          { prompts: [path] },
          { packages: [path] },
          { packages: [{ source: path }] },
        ]) {
          configure(settings)
          assert.deepStrictEqual(yield* openedFor(), safe, JSON.stringify(settings))
        }

        configure({ packages: ["../packaged"] })
        writeFileSync(join(packaged, "package.json"), JSON.stringify({ pi: { skills: [path] } }))
        assert.deepStrictEqual(yield* openedFor(), safe, `manifest ${path}`)
      }

      writeFileSync(join(packaged, "package.json"), "{}")
      configure({ extensions: ["../linked/x"], packages: ["../packaged"] })
      mkdirSync(join(folder, ".agents", "skills", "notes"), { recursive: true })

      for (const link of [
        "linked",
        ".pi",
        join(".pi", "settings.json"),
        join("packaged", "package.json"),
        join(".agents", "skills"),
        join(".agents", "skills", "notes"),
      ])
        for (const target of [share, null])
          assert.deepStrictEqual(
            yield* openedFor(new Map([[join(folder, link), target]])),
            safe,
            `link ${link} to ${target}`,
          )
    }).pipe(Effect.provide(NodeFileSystem.layer)),
)

it.live("stops reading a folder too large to fingerprint, and lists its commands afresh", () =>
  Effect.gen(function* () {
    const { home, folder, configure } = yield* repository
    const huge = join(folder, "huge")
    mkdirSync(huge)
    const { stat } = yield* FileSystem.FileSystem
    const directory = yield* stat(huge)
    const names = Array.from({ length: 30 }, (_, index) => `folder-${index}`)
    const depthOf = (path: string) => path.slice(huge.length).split(/[\\/]/).length - 1
    let visits = 0

    const visit = () =>
      Effect.sync(() => {
        visits += 1

        return directory
      })

    const hugeFolder = wrappedFileSystem((fs) => ({
      stat: (path) => (path.startsWith(huge) ? visit() : fs.stat(path)),
      lstat: (path) => (path.startsWith(huge) ? visit() : fs.lstat(path)),
      realPath: (path) => (path.startsWith(huge) ? Effect.succeed(path) : fs.realPath(path)),
      readLink: (path) =>
        path.startsWith(huge) ? fileSystemFailure("readLink", "NotFound") : fs.readLink(path),
      readDirectory: (path) =>
        path.startsWith(huge)
          ? Effect.succeed(depthOf(path) < 3 ? names : [])
          : fs.readDirectory(path),
    }))

    for (const settings of [
      { extensions: ["../huge"] },
      { skills: ["../huge/*.md"] },
      { packages: ["../huge"] },
    ]) {
      configure(settings)
      visits = 0

      const listings = yield* twoListings(folder, home).pipe(Effect.provide(hugeFolder))

      assert.deepStrictEqual(listings, ["listed-1", "listed-2"])
      assert.isAtMost(visits, 10_000)
    }
  }).pipe(Effect.provide(NodeFileSystem.layer)),
)

it.live("keeps a listing until a file that a project's pi settings name changes", () =>
  Effect.gen(function* () {
    const { home, folder, configure } = yield* repository
    const named = join(folder, "named")
    const inHome = join(home, "named")
    const linked = join(folder, "linked")
    mkdirSync(named)
    mkdirSync(inHome)
    mkdirSync(join(folder, "packaged"))
    writeFileSync(
      join(folder, "packaged", "package.json"),
      JSON.stringify({ pi: { extensions: ["../named/run.ts"] } }),
    )
    symlinkSync(named, linked, "junction")

    for (const [settings, file] of [
      [{ extensions: ["../named/run.ts"] }, join(named, "run.ts")],
      [{ extensions: ["../linked/run.ts"] }, join(named, "run.ts")],
      [{ extensions: [join(named, "run.ts")] }, join(named, "run.ts")],
      [{ extensions: [pathToFileURL(join(named, "run.ts")).href] }, join(named, "run.ts")],
      [{ skills: ["~/named"] }, join(inHome, "SKILL.md")],
      [{ prompts: ["../named/*.md"] }, join(named, "prompt.md")],
      [{ packages: ["../named"] }, join(named, "index.ts")],
      [{ extensions: ["../packaged"], packages: ["../packaged"] }, join(named, "run.ts")],
    ] as const) {
      const label = JSON.stringify(settings)
      configure(settings)
      writeFileSync(file, "")
      assert.deepStrictEqual(yield* twoListings(folder, home), ["listed-1", "listed-1"], label)

      const before = yield* commandFingerprint("pi", folder, home)
      writeFileSync(file, "edited")
      assert.notEqual(before, yield* commandFingerprint("pi", folder, home), label)
    }
  }).pipe(Effect.provide(NodeFileSystem.layer)),
)
