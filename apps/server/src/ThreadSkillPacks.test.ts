import { assert, it } from "@effect/vitest"
import {
  type AgentHarness,
  SandboxPlace,
  type Thread,
  TextPart,
  localPlace,
  threadLists,
} from "@glass/contracts"
import { Effect, Predicate } from "effect"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { threadsFixture, repository, settled } from "../test/threadsFixture"
import { ExecutableFile } from "../test/fakeRepositories"
import { skillFile, writeFile } from "../test/skillFiles"
import { until } from "../test/until"

const acmeSkills = { owner: "acme", repo: "skills" }

const teamUrl = "https://github.com/acme/skills/tree/main/skills/team"

const named = (commands: ReadonlyArray<{ name: string }>) => commands.map(({ name }) => name)

const pi = { harness: "pi", model: null, effort: null, skillPacks: ["team"] } as const

const storedPins = (home: string) => {
  const database = new DatabaseSync(join(home, ".project-glass", "glass.db"), { readOnly: true })

  try {
    return database
      .prepare("SELECT DISTINCT commit_sha FROM skill_pack_pin ORDER BY commit_sha")
      .all()
      .map(({ commit_sha }) => commit_sha)
  } finally {
    database.close()
  }
}

it.live(
  "gives a Thread the Skill packs it was created with, at their commits for its whole life",
  () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture

      const first = f.github.pushRepository(acmeSkills, "main", {
        "skills/team/architect/SKILL.md": skillFile("architect", "Shape a design."),
        "skills/team/architect/run.sh": new ExecutableFile("echo hi"),
        "skills/team/review/deep/critic/SKILL.md": skillFile("critic", "Find the flaws."),
      })

      const { source } = yield* f.client.PreviewSkillPack({ url: teamUrl })
      yield* f.client.AddSkillPack({ source, commit: first, name: "team" })

      const local = yield* f.start("show the skills", pi)
      const sandboxed = yield* f.startSandbox("show the skills", pi)

      const sentSkills = (thread: Thread) =>
        f
          .transcript(thread.id, settled(1))
          .pipe(
            Effect.map(([turn]) => turn?.parts.find((part) => Predicate.isTagged(part, "Text"))),
          )

      const commandsOf = (thread: Thread, client = f.client) =>
        client.ListThreadCommands({ threadId: thread.id }).pipe(Effect.map(named))

      for (const thread of [local, sandboxed]) {
        assert.deepStrictEqual(thread.skillPacks, [{ name: "team", commit: first }])
        assert.deepStrictEqual(
          yield* sentSkills(thread),
          TextPart.make({
            text: "team/.claude-plugin/plugin.json,team/skills/architect/SKILL.md,team/skills/architect/run.sh,team/skills/critic/SKILL.md",
          }),
        )
        assert.deepStrictEqual(yield* commandsOf(thread), ["team:architect", "team:critic"])
      }

      const second = f.github.pushRepository(acmeSkills, "main", {
        "skills/team/planner/SKILL.md": skillFile("planner", "Plan the work."),
      })

      yield* f.client.UpdateSkillPack({ name: "team", commit: second })
      const later = yield* f.start("Say hello", pi)
      yield* f.client.RemoveSkillPack({ name: "team" })

      const relaunched = yield* f.restart

      const threads = yield* until(relaunched.WatchThreads().pipe(threadLists))

      assert.deepStrictEqual(
        threads.map(({ skillPacks }) => skillPacks),
        [
          [{ name: "team", commit: second }],
          [{ name: "team", commit: first }],
          [{ name: "team", commit: first }],
        ],
      )
      assert.deepStrictEqual(yield* commandsOf(local, relaunched), [
        "team:architect",
        "team:critic",
      ])
      assert.deepStrictEqual(yield* commandsOf(later, relaunched), ["team:planner"])

      yield* relaunched.RemoveThread({ threadId: local.id })
      yield* relaunched.RemoveThread({ threadId: sandboxed.id })
      assert.deepStrictEqual(storedPins(f.home), [second])
    }),
)

it.live(
  "lists the skills a new Thread would get, from the packs picked and their current commits",
  () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture

      const first = f.github.pushRepository(acmeSkills, "main", {
        "skills/team/architect/SKILL.md": skillFile("architect", "Shape a design."),
      })

      const { source } = yield* f.client.PreviewSkillPack({ url: teamUrl })
      yield* f.client.AddSkillPack({ source, commit: first, name: "team" })
      yield* f.client.LinkLocalCheckout({ path: f.clone.checkout })

      const commandsFor = (skillPacks: ReadonlyArray<string>) =>
        f.client
          .ListNewThreadCommands({
            harness: "pi",
            place: localPlace,
            repository,
            skillPacks,
            localSkills: false,
          })
          .pipe(Effect.map(named))

      assert.deepStrictEqual(yield* commandsFor([]), [])
      assert.deepStrictEqual(yield* commandsFor(["team"]), ["team:architect"])
      assert.deepStrictEqual(yield* commandsFor(["gone"]), [])
      assert.deepStrictEqual(yield* commandsFor(["gone", "team"]), ["team:architect"])

      const started = yield* f.start("Say hello", pi)

      const second = f.github.pushRepository(acmeSkills, "main", {
        "skills/team/planner/SKILL.md": skillFile("planner", "Plan the work."),
      })

      yield* f.client.UpdateSkillPack({ name: "team", commit: second })

      assert.deepStrictEqual(yield* commandsFor(["team"]), ["team:planner"])

      const commandsOf = (thread: Thread) =>
        f.client.ListThreadCommands({ threadId: thread.id }).pipe(Effect.map(named))

      assert.deepStrictEqual(yield* commandsOf(started), ["team:architect"])
    }),
)

it.live(
  "sends pi the Local skill from the composer when a pack declares the same name in a different folder",
  () =>
    Effect.gen(function* () {
      const f = yield* threadsFixture

      const commit = f.github.pushRepository(acmeSkills, "main", {
        "skills/team/audit/SKILL.md": skillFile("review", "Pack review."),
        "skills/team/plan/SKILL.md": skillFile("plan", "Make a plan."),
      })

      const { source } = yield* f.client.PreviewSkillPack({ url: teamUrl })
      yield* f.client.AddSkillPack({ source, commit, name: "team" })
      writeFile(
        join(f.home, ".agents", "skills", "mine", "SKILL.md"),
        skillFile("review", "Local review."),
      )

      writeFile(
        join(f.home, ".agents", "skills", "padded", "SKILL.md"),
        skillFile('" plan "', "Shadow plan."),
      )

      const options = { ...pi, localSkills: true }
      assert.deepStrictEqual(
        yield* f.client.ListNewThreadCommands({
          ...options,
          place: SandboxPlace.make({ providerId: "fake" }),
          repository,
        }),
        [
          { name: "skill:review", description: "Local review." },
          { name: "skill:plan", description: "Make a plan." },
        ],
      )

      const thread = yield* f.startSandbox("show the skills", options)
      const [turn] = yield* f.transcript(thread.id, settled(1))

      assert.deepStrictEqual(
        turn?.parts.find((part) => Predicate.isTagged(part, "Text")),
        TextPart.make({
          text: "local/.claude-plugin/plugin.json,local/skills/mine/SKILL.md,team/.claude-plugin/plugin.json,team/skills/plan/SKILL.md",
        }),
      )
    }),
)

it.live("names a Sandbox Thread's skills for its composer, before its Sandbox exists", () =>
  Effect.gen(function* () {
    const f = yield* threadsFixture

    const commit = f.github.pushRepository(acmeSkills, "main", {
      "skills/team/architect/SKILL.md": skillFile("architect", "Shape a design."),
    })

    const { source } = yield* f.client.PreviewSkillPack({ url: teamUrl })
    yield* f.client.AddSkillPack({ source, commit, name: "team" })

    const grilling = skillFile("grilling", "Ask hard questions.")

    for (const folder of [".claude", ".agents"]) {
      writeFile(join(f.home, folder, "skills", "grilling", "SKILL.md"), grilling)
    }

    const commandsFor = (harness: AgentHarness, localSkills: boolean) =>
      f.client.ListNewThreadCommands({
        harness,
        place: SandboxPlace.make({ providerId: "fake" }),
        repository,
        skillPacks: ["team"],
        localSkills,
      })

    assert.deepStrictEqual(yield* commandsFor("claude-code", false), [
      { name: "team:architect", description: "(team) Shape a design." },
    ])
    assert.deepStrictEqual(yield* commandsFor("claude-code", true), [
      { name: "local:grilling", description: "(local) Ask hard questions." },
      { name: "team:architect", description: "(team) Shape a design." },
    ])
    assert.deepStrictEqual(yield* commandsFor("pi", true), [
      { name: "skill:grilling", description: "Ask hard questions." },
      { name: "skill:architect", description: "Shape a design." },
    ])

    const started = yield* f.startSandbox("Say hello", {
      harness: "claude-code",
      model: null,
      effort: null,
      skillPacks: ["team"],
      localSkills: true,
    })

    yield* f.transcript(started.id, settled(1))

    assert.deepStrictEqual(
      named(yield* f.client.ListThreadCommands({ threadId: started.id })),
      named(yield* commandsFor("claude-code", true)),
    )
  }),
)
