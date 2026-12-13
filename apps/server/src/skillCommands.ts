import { type AgentCommand, type AgentHarness, Skill } from "@glass/contracts"
import type { SentSkill, SkillSource } from "./agentHost/protocol"
import { readSkill } from "./skillPackContents"

const described = ({ name, files }: SentSkill) => {
  const file = files.find(({ path }) => path === "SKILL.md")
  const skill = file && readSkill(name, new TextDecoder().decode(file.contents))

  return skill instanceof Skill ? [{ folder: name, skill }] : []
}

const namedByPack =
  (describe: (pack: string, description: string) => string) =>
  (sources: ReadonlyArray<SkillSource>): ReadonlyArray<AgentCommand> =>
    sources.flatMap(({ name, skills }) =>
      skills.flatMap(described).map(({ folder, skill }) => ({
        name: `${name}:${folder}`,
        description: describe(name, skill.description),
      })),
    )

// WARNING: must match how each harness names a sent skill; the claude-skill-pack, pi-skill-pack and codex-skill-pack recordings pin it.
const commandsBy: Record<
  AgentHarness,
  (sources: ReadonlyArray<SkillSource>) => ReadonlyArray<AgentCommand>
> = {
  "claude-code": namedByPack((pack, description) => `(${pack}) ${description}`),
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
  codex: namedByPack((_, description) => description),
}

export const skillCommands = (
  harness: AgentHarness,
  sources: ReadonlyArray<SkillSource>,
): ReadonlyArray<AgentCommand> => commandsBy[harness](sources)
