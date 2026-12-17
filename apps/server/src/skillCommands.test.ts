import { assert, it } from "@effect/vitest"
import { skillFile } from "../test/skillFiles"
import type { SkillSource } from "./agentHost/protocol"
import { skillCommands, skillsToSend } from "./skillCommands"

const source = (
  name: string,
  skills: ReadonlyArray<{ folder: string; name: string; description: string }>,
): SkillSource => ({
  name,
  skills: skills.map(({ folder, name: skill, description }) => ({
    name: folder,
    files: [
      {
        path: "SKILL.md",
        executable: false,
        contents: new TextEncoder().encode(skillFile(skill, description)),
      },
    ],
  })),
})

const team = source("team", [
  { folder: "team", name: "architect", description: "Shape a design." },
  { folder: "grilling", name: "grilling", description: "Ask hard questions." },
])

const local = source("local", [{ folder: "grilling", name: "grilling", description: "Ask me." }])

it("names a sent Skill pack's skills as Claude Code does, after its plugin and folder", () => {
  assert.deepStrictEqual(skillCommands("claude-code", [local, team]), [
    { name: "local:grilling", description: "(local) Ask me." },
    { name: "team:team", description: "(team) Shape a design." },
    { name: "team:grilling", description: "(team) Ask hard questions." },
  ])
})

it("names a sent Skill pack's skills as Codex does, after its plugin and folder, with the skill's own description", () => {
  assert.deepStrictEqual(skillCommands("codex", [local, team]), [
    { name: "local:grilling", description: "Ask me." },
    { name: "team:team", description: "Shape a design." },
    { name: "team:grilling", description: "Ask hard questions." },
  ])
})

it("names a sent Skill pack's skills as pi does, by their own name, keeping the first of a name", () => {
  const sent = skillsToSend("pi", { packs: [team], local: [local] })
  assert.deepStrictEqual(skillCommands("pi", sent), [
    { name: "skill:grilling", description: "Ask me." },
    { name: "skill:architect", description: "Shape a design." },
  ])
})
