import type { AgentCommand, AgentHarness } from "@glass/contracts"
import type { SentSkill, SkillSource } from "./agentHost/protocol"
import { readSkill, type Skill } from "./skillContents"

const skillOf = ({ files }: SentSkill) => {
  const file = files.find(({ path }) => path === "SKILL.md")

  return file && readSkill(new TextDecoder().decode(file.contents))
}

const commandBy: Record<
  AgentHarness,
  (source: string, folder: string, skill: Skill) => AgentCommand
> = {
  "claude-code": (source, folder, skill) => ({
    name: `${source}:${folder}`,
    description: `(${source}) ${skill.description}`,
    skill: `${source}:${folder}`,
  }),
  codex: (source, folder, skill) => ({
    name: `${source}:${folder}`,
    description: skill.description,
    skill: `${source}:${folder}`,
  }),
  pi: (_source, _folder, skill) => ({
    name: `skill:${skill.name}`,
    description: skill.description,
    skill: skill.name,
  }),
}

export const skillCommands = (
  harness: AgentHarness,
  sources: ReadonlyArray<SkillSource>,
): ReadonlyArray<AgentCommand> =>
  sources.flatMap(({ name, skills }) =>
    skills.flatMap((sent) => {
      const skill = skillOf(sent)

      return skill ? [commandBy[harness](name, sent.name, skill)] : []
    }),
  )
