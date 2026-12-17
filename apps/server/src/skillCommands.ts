import type { AgentCommand, AgentHarness, Skill } from "@glass/contracts"
import type { SentSkill, SkillSource } from "./agentHost/protocol"
import { isSkill, readSkill } from "./skillPackContents"

const skillOf = ({ name, files }: SentSkill) => {
  const file = files.find(({ path }) => path === "SKILL.md")
  const skill = file && readSkill(name, new TextDecoder().decode(file.contents))

  return isSkill(skill) ? skill : undefined
}

type Sources = ReadonlyArray<SkillSource>

export const skillsToSend = (
  harness: AgentHarness,
  { local, packs }: { local: Sources; packs: Sources },
): Sources => {
  const sources = [...local, ...packs]

  if (harness !== "pi") return sources

  const names = new Set<string>()

  return sources.flatMap(({ name, skills }) => {
    const chosen = skills.filter((sent) => {
      const skill = skillOf(sent)

      if (!skill || names.has(skill.name)) return false

      names.add(skill.name)

      return true
    })

    return chosen.length === 0 ? [] : [{ name, skills: chosen }]
  })
}

const commandBy: Record<
  AgentHarness,
  (pack: string, folder: string, skill: Skill) => AgentCommand
> = {
  "claude-code": (pack, folder, skill) => ({
    name: `${pack}:${folder}`,
    description: `(${pack}) ${skill.description}`,
  }),
  codex: (pack, folder, skill) => ({ name: `${pack}:${folder}`, description: skill.description }),
  pi: (_pack, _folder, skill) => ({ name: `skill:${skill.name}`, description: skill.description }),
}

export const skillCommands = (
  harness: AgentHarness,
  sources: Sources,
): ReadonlyArray<AgentCommand> =>
  sources.flatMap(({ name, skills }) =>
    skills.flatMap((sent) => {
      const skill = skillOf(sent)

      return skill ? [commandBy[harness](name, sent.name, skill)] : []
    }),
  )
