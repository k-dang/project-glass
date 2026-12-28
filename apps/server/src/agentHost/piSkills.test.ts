import { assert, it } from "@effect/vitest"
import { piSkillBlock, piSkillsIn } from "./piSkills"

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
