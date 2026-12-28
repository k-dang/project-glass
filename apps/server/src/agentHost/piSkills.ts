import { stripFrontmatter } from "@earendil-works/pi-coding-agent"
import { mayReferenceSkills } from "@glass/contracts"
import { Effect, type FileSystem } from "effect"
import { dirname } from "node:path"
import { warn } from "../diagnosticLog"
import type { DeliveredMessage, DeliveredTurn } from "./deliveredMessage"
import type { AvailableCommands } from "./piRpc"
import { namedSkills } from "./skillReferences"

interface PiSkill {
  readonly name: string
  readonly path: string
}

export type ListedCommand = (typeof AvailableCommands.Type)["commands"][number]

export const listedSkill = ({ name, source, sourceInfo }: ListedCommand): PiSkill | undefined =>
  source === "skill" ? { name: name.replace(/^skill:/, ""), path: sourceInfo.path } : undefined

export const piSkillsIn = (written: string, commands: ReadonlyArray<ListedCommand>) => {
  const [, leading] = /^\/(\S+)/.exec(written) ?? []

  if (commands.some(({ name, source }) => source === "extension" && name === leading)) return []

  return namedSkills(
    written,
    commands.flatMap((command) => listedSkill(command) ?? []),
  ).filter(({ name }) => `skill:${name}` !== leading)
}

export const piSkillBlock = ({ name, path }: PiSkill, contents: string) =>
  `<skill name="${name}" location="${path}">\nReferences are relative to ${dirname(path)}.\n\n${stripFrontmatter(contents).trim()}\n</skill>`

export const withSkills = <Sent extends DeliveredMessage | DeliveredTurn, E>(
  listed: Effect.Effect<typeof AvailableCommands.Type, E>,
  fs: FileSystem.FileSystem,
  sent: Sent,
): Effect.Effect<Sent> =>
  !mayReferenceSkills(sent.prompt.written)
    ? Effect.succeed(sent)
    : Effect.gen(function* () {
        const { commands } = yield* listed

        const blocks = yield* Effect.forEach(
          piSkillsIn(sent.prompt.written, commands),
          (skill) =>
            fs.readFileString(skill.path).pipe(
              Effect.flatMap((contents) => Effect.try(() => [piSkillBlock(skill, contents)])),
              Effect.tapError((cause) => warn("Couldn't read a skill a message names", cause)),
              Effect.orElseSucceed((): ReadonlyArray<string> => []),
            ),
          { concurrency: 4 },
        )

        return {
          ...sent,
          prompt: { ...sent.prompt, blocks: [...sent.prompt.blocks, ...blocks.flat()] },
        }
      }).pipe(
        Effect.tapError((cause) => warn("Couldn't list the skills a message names", cause)),
        Effect.orElseSucceed(() => sent),
      )
