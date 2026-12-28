import { type AgentCommand, type SkillReference, skillReferences } from "@glass/contracts"
import { type Prompt, promptText } from "../prompt"
import { HostThreadError } from "./protocol"

export const skillWaitsForNextTurn = new HostThreadError({
  message: "The agent can only use a skill at the start of a Turn.",
})

const skillsIn = (written: string, commands: ReadonlyArray<AgentCommand>) =>
  skillReferences(
    written,
    new Set(commands.flatMap(({ skill }) => (skill === undefined ? [] : [skill]))),
  )

export const invokesSkill = ({ written }: Prompt, commands: ReadonlyArray<AgentCommand>) =>
  skillsIn(written, commands).length > 0

const withSlashes = (written: string, references: ReadonlyArray<SkillReference>) =>
  references.reduceRight(
    (text, { start }) => `${text.slice(0, start)}/${text.slice(start + 1)}`,
    written,
  )

export const claudeTexts = (
  prompt: Prompt,
  commands: ReadonlyArray<AgentCommand>,
): ReadonlyArray<string> => {
  const { written, blocks } = prompt
  const references = skillsIn(written, commands)
  const last = references.at(-1)

  if (last === undefined) return [promptText(prompt)]

  const whole = promptText({ written: withSlashes(written, references), blocks })
  const leading = /^\/(\S+)/.exec(written)?.[1]

  if (commands.some(({ name }) => name === leading)) return [whole]

  const after = written.slice(last.end)
  const invocation = `/${last.name}${/^\S/.test(after) ? " " : ""}${after}`

  return written.slice(0, last.start).trim() === ""
    ? [promptText({ written: invocation, blocks })]
    : [whole, invocation]
}

export const namedSkills = <Skill extends { readonly name: string }>(
  written: string,
  skills: ReadonlyArray<Skill>,
): ReadonlyArray<Skill> => {
  const offered = new Set(skills.map(({ name }) => name))
  const named = new Set(skillReferences(written, offered).map(({ name }) => name))

  return skills.filter(({ name }) => named.has(name))
}
