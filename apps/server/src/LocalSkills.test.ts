import { assert, it } from "@effect/vitest"
import { type Thread, TextPart } from "@glass/contracts"
import {
  ConfigProvider,
  Context,
  Deferred,
  Effect,
  type FileSystem,
  Layer,
  Option,
  Predicate,
} from "effect"
import { chmodSync, mkdirSync, symlinkSync } from "node:fs"
import { join } from "node:path"
import { threadsFixture, settled } from "../test/threadsFixture"
import { isolatedHome, LAUNCH_TOKEN } from "../test/harness"
import { skillFile, writeFile } from "../test/skillFiles"
import { wrappedFileSystem } from "../test/wrappedFileSystem"
import { LocalSkills } from "./LocalSkills"
import { ServerConfig } from "./ServerConfig"

const pi = { harness: "pi", model: null, effort: null } as const

const localSkillsIn = Effect.fnUntraced(function* (
  home: string,
  wrap: (fs: FileSystem.FileSystem) => Partial<FileSystem.FileSystem>,
) {
  const services = yield* Layer.build(
    LocalSkills.layer.pipe(
      Layer.provide(ServerConfig.layer),
      Layer.provide(wrappedFileSystem(wrap)),
      Layer.provide(
        ConfigProvider.layer(
          ConfigProvider.fromEnvRecord({
            GLASS_PORT: "0",
            GLASS_TOKEN: LAUNCH_TOKEN,
            GLASS_HOME: home,
          }),
        ),
      ),
    ),
  )

  return Context.get(services, LocalSkills)
})

it.live(
  "gives a Sandbox Thread the Local skills its harness reads, as they are when it starts",
  () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const dotfiles = join(f.home, "dotfiles", "skills")

      writeFile(
        join(dotfiles, "grilling", "SKILL.md"),
        skillFile("grilling", "Ask hard questions."),
      )
      mkdirSync(join(f.home, ".agents", "skills"), { recursive: true })
      symlinkSync(join(dotfiles, "grilling"), join(f.home, ".agents", "skills", "grilling"))
      writeFile(
        join(f.home, ".pi", "agent", "skills", "notes", "deep", "SKILL.md"),
        skillFile("notes", "Take notes."),
      )
      writeFile(
        join(f.home, ".claude", "skills", "tidy", "SKILL.md"),
        skillFile("tidy", "Tidy up."),
      )
      writeFile(
        join(f.home, ".claude", "skills", "archive", "old", "SKILL.md"),
        skillFile("old", "Claude Code doesn't look this deep."),
      )
      symlinkSync(join(f.home, "dotfiles", "gone"), join(f.home, ".agents", "skills", "gone"))
      symlinkSync(join(dotfiles, "gone.sh"), join(dotfiles, "grilling", "run.sh"))
      symlinkSync("cycle", join(f.home, ".agents", "skills", "cycle"))
      symlinkSync("cycle.sh", join(dotfiles, "grilling", "cycle.sh"))
      writeFile(join(dotfiles, "grilling", "secret.txt"), "Only for me.")
      chmodSync(join(dotfiles, "grilling", "secret.txt"), 0o000)
      writeFile(join(f.home, ".agents", "skills", "draft", "SKILL.md"), "No frontmatter yet.\n")

      for (const folder of [".agents", ".claude"]) {
        writeFile(
          join(f.home, folder, "skills", "unnamed", "SKILL.md"),
          "---\ndescription: No name.\n---\n",
        )
      }

      assert.deepStrictEqual(yield* f.client.ListLocalSkills({ harness: "pi" }), [
        "grilling",
        "notes",
      ])
      assert.deepStrictEqual(yield* f.client.ListLocalSkills({ harness: "claude-code" }), ["tidy"])

      const commandsOf = (thread: Thread) =>
        f.client
          .ListThreadCommands({ threadId: thread.id })
          .pipe(Effect.map((commands) => commands.map(({ name }) => name)))

      const sandboxed = yield* f.startSandbox("Say hello", { ...pi, localSkills: true })
      const without = yield* f.startSandbox("Say hello", pi)
      const local = yield* f.start("Say hello", { ...pi, localSkills: true })

      assert.deepStrictEqual(
        [sandboxed, without, local].map(({ localSkills }) => localSkills),
        [true, false, false],
      )

      for (const thread of [sandboxed, without, local]) yield* f.transcript(thread.id, settled(1))

      assert.deepStrictEqual(yield* commandsOf(sandboxed), ["local:deep", "local:grilling"])
      assert.deepStrictEqual(yield* commandsOf(without), [])
      assert.deepStrictEqual(yield* commandsOf(local), [])

      writeFile(join(dotfiles, "planner", "SKILL.md"), skillFile("planner", "Plan the work."))
      symlinkSync(join(dotfiles, "planner"), join(f.home, ".agents", "skills", "planner"))

      assert.deepStrictEqual(yield* commandsOf(sandboxed), [
        "local:deep",
        "local:grilling",
        "local:planner",
      ])
    }),
)

it.live(
  "sends each Local skill name once, from the folder pi reads first, with every file its symlinks share",
  () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture
      const shared = join(f.home, "dotfiles", "scripts")
      const twin = skillFile("twin", "A shared skill.")

      writeFile(join(shared, "run.sh"), "echo hi")

      for (const name of ["plan", "review"]) {
        writeFile(
          join(f.home, ".agents", "skills", name, "SKILL.md"),
          skillFile(name, `Do ${name}.`),
        )
        symlinkSync(shared, join(f.home, ".agents", "skills", name, "scripts"))
      }

      symlinkSync(
        join(f.home, ".agents", "skills", "plan"),
        join(f.home, ".agents", "skills", "plan", "loop"),
      )

      for (const [folder, file] of [
        [join(f.home, ".pi", "agent", "skills"), "first.txt"],
        [join(f.home, ".agents", "skills"), "second.txt"],
      ] as const) {
        writeFile(join(folder, "order", "SKILL.md"), skillFile("order", "Read first."))
        writeFile(join(folder, "order", file), file)
      }

      writeFile(join(f.home, ".pi", "agent", "skills", "twin", "SKILL.md"), twin)
      writeFile(join(f.home, ".agents", "skills", "twin", "SKILL.md"), twin)
      symlinkSync(
        join(f.home, ".pi", "agent", "skills", "twin"),
        join(f.home, ".agents", "skills", "alias"),
      )

      const thread = yield* f.startSandbox("show the skills", { ...pi, localSkills: true })
      const [turn] = yield* f.transcript(thread.id, settled(1))

      assert.deepStrictEqual(
        turn?.parts.find((part) => Predicate.isTagged(part, "Text")),
        TextPart.make({
          text: "local/.claude-plugin/plugin.json,local/skills/order/SKILL.md,local/skills/order/first.txt,local/skills/plan/SKILL.md,local/skills/plan/scripts/run.sh,local/skills/review/SKILL.md,local/skills/review/scripts/run.sh,local/skills/twin/SKILL.md",
        }),
      )
    }),
)

it.live("reads Local skills together, naming their folders in the order pi reads them", () =>
  Effect.gen(function* () {
    const home = yield* isolatedHome
    const folder = join(home, ".agents", "skills")
    const laterRead = yield* Deferred.make<void>()

    writeFile(join(folder, "a", "tool", "SKILL.md"), skillFile("alpha", "First."))
    writeFile(join(folder, "a", "tool", "a.txt"), "a")
    writeFile(join(folder, "b", "tool", "SKILL.md"), skillFile("beta", "Second."))
    writeFile(join(folder, "b", "tool", "b.txt"), "b")

    const local = yield* localSkillsIn(home, (fs) => ({
      readFile: (path) =>
        path.endsWith("a.txt")
          ? Deferred.await(laterRead).pipe(Effect.andThen(fs.readFile(path)))
          : fs
              .readFile(path)
              .pipe(
                Effect.tap(() =>
                  path.endsWith("b.txt") ? Deferred.succeed(laterRead, undefined) : Effect.void,
                ),
              ),
    }))

    const source = yield* local.source("pi")

    assert.deepStrictEqual(
      Option.map(source, ({ skills }) =>
        skills.map(({ name, files }) => [name, files.map(({ path }) => path)]),
      ),
      Option.some([
        ["tool", ["SKILL.md", "a.txt"]],
        ["tool-2", ["SKILL.md", "b.txt"]],
      ]),
    )
  }),
)
