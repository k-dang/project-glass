import { assert, it } from "@effect/vitest"
import { Effect, FileSystem } from "effect"
import { asWritten } from "../prompt"
import { piSkillBlock, piSkillsIn, withSkills } from "./piSkills"

const skill = (name: string) => ({
  name: `skill:${name}`,
  source: "skill",
  sourceInfo: { path: `/skills/${name}/SKILL.md` },
})

it("picks the skills pi won't expand itself, and writes each as pi does", () => {
  const commands = [
    skill("greet"),
    skill("plan"),
    { name: "deploy", source: "extension", sourceInfo: { path: "/deploy.ts" } },
  ]

  const greet = { name: "greet", path: "/skills/greet/SKILL.md" }
  const plan = { name: "plan", path: "/skills/plan/SKILL.md" }

  assert.deepStrictEqual(piSkillsIn("Use $greet, $plan and $greet", commands), [greet, plan])
  assert.deepStrictEqual(piSkillsIn("/skill:greet $plan $greet", commands), [plan])
  assert.deepStrictEqual(piSkillsIn("/deploy $greet", commands), [])
  assert.equal(
    piSkillBlock(greet, "---\nname: greet\n---\n\nSay hello.\n"),
    '<skill name="greet" location="/skills/greet/SKILL.md">\nReferences are relative to /skills/greet.\n\nSay hello.\n</skill>',
  )
})

it.effect("still gives pi the skills it can read when another's file is gone", () =>
  Effect.gen(function* () {
    const fs = FileSystem.makeNoop({
      readFileString: (path) =>
        path.includes("greet")
          ? Effect.succeed("Say hello.")
          : FileSystem.makeNoop({}).readFileString(path),
    })

    const message = "Use $plan, then $greet"

    const { prompt } = yield* withSkills(
      Effect.succeed({ commands: [skill("plan"), skill("greet")] }),
      fs,
      { message, images: [], context: null, prompt: asWritten(message) },
    )

    assert.equal(prompt.written, message)
    assert.deepStrictEqual(prompt.blocks, [
      piSkillBlock({ name: "greet", path: "/skills/greet/SKILL.md" }, "Say hello."),
    ])
  }),
)
