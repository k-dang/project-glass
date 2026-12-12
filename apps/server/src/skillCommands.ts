import { type AgentCommand, type AgentHarness, Skill } from "@glass/contracts"
import type { SentSkill, SkillSource } from "./agentHost/protocol"
import { readSkill } from "./skillPackContents"

const described = ({ name, files }: SentSkill) => {
  const file = files.find(({ path }) => path === "SKILL.md")
  const skill = file && readSkill(name, new TextDecoder().decode(file.contents))

  return skill instanceof Skill ? [{ folder: name, skill }] : []
}

// WARNING: must match how each harness names a sent skill; claude-skill-pack and pi-skill-pack recordings pin it.
const commandsBy: Record<
  AgentHarness,
  (sources: ReadonlyArray<SkillSource>) => ReadonlyArray<AgentCommand>
> = {
  "claude-code": (sources) =>
    sources.flatMap(({ name, skills }) =>
      skills.flatMap(described).map(({ folder, skill }) => ({
        name: `${name}:${folder}`,
        description: `(${name}) ${skill.description}`,
      })),
    ),
  pi: (sources) => {
    const kept = new Map<string, Skill>()

    for (const { skill } of sources.flatMap(({ skills }) => skills.flatMap(described))) {
      if (!kept.has(skill.name)) kept.set(skill.name, skill)
    }

    return [...kept.values()].map(({ name, description }) => ({
      name: `skill:${name}`,
      description,
    }))
  },
}

export const skillCommands = (
  harness: AgentHarness,
  sources: ReadonlyArray<SkillSource>,
): ReadonlyArray<AgentCommand> => commandsBy[harness](sources)
