import type { Image } from "@glass/contracts"
import { Predicate, type Schema } from "effect"
import { GLASS_MCP_PREFIX } from "../src/agentHost/toolCalls"
import {
  type FakeModelDelta,
  type FakeModelRequest,
  askedIndex,
  firstUserText,
  textOf,
} from "./fakeModelProvider"

export interface Tool {
  readonly name: string
  readonly arguments: Schema.JsonObject
}

interface Step {
  readonly thinking?: string
  readonly tools?: ReadonlyArray<Tool> | ((results: ReadonlyArray<string>) => ReadonlyArray<Tool>)
  readonly text?: string
}

export type ScriptedTurn = readonly [message: string, steps: ReadonlyArray<Step>]

export const bash = (command: string): Tool => ({ name: "bash", arguments: { command } })

export const read = (path: string): Tool => ({ name: "read", arguments: { path } })

export const write = (path: string, content: string): Tool => ({
  name: "write",
  arguments: { path, content },
})

export const edit = (path: string, edits: Array<{ oldText: string; newText: string }>): Tool => ({
  name: "edit",
  arguments: { path, edits },
})

export const glassTool = (name: string, args: Schema.JsonObject): Tool => ({
  name: `${GLASS_MCP_PREFIX}${name}`,
  arguments: args,
})

export const lines = (...parts: ReadonlyArray<string>) => parts.join("\n")

export const slowReply = `Working through it one step at a time. ${Array.from(
  { length: 12 },
  (_, step) => `Step ${step + 1} looks fine.`,
).join(" ")} All done.`

export const scriptedThread = ({
  name,
  images = () => [],
  turns,
  startingWith,
}: {
  readonly name: string
  readonly images?: () => ReadonlyArray<Image>
  readonly turns: readonly [ScriptedTurn, ...ReadonlyArray<ScriptedTurn>]
  readonly startingWith?: ScriptedTurn
}) => {
  const [[opening], ...followUps] = turns
  const scripts = new Map(turns)

  const reply = (input: FakeModelRequest): ReadonlyArray<FakeModelDelta> | undefined => {
    const { messages } = input
    const asked = askedIndex(input)
    const askedText = textOf(messages[asked]).split("\n\n<glass_mandate>")[0]!

    const steps =
      scripts.get(askedText) ??
      (startingWith !== undefined && askedText.startsWith(startingWith[0])
        ? startingWith[1]
        : askedText.includes(opening)
          ? scripts.get(opening)
          : undefined)

    if (!firstUserText(input).includes(opening) || steps === undefined) return undefined

    const sinceUser = messages.slice(asked + 1)
    const index = sinceUser.filter(({ role }) => role === "assistant").length
    const step = steps[index]

    if (step === undefined) return undefined

    const { thinking, tools = [], text } = step

    const called = Predicate.isFunction(tools)
      ? tools(sinceUser.filter(({ role }) => role === "tool").map(textOf))
      : tools

    return [
      ...(thinking === undefined ? [] : [{ thinking }]),
      ...called.map((tool, position) => ({
        toolCall: { id: `scripted-${messages.length}-${position}`, ...tool },
      })),
      ...(text === undefined ? [] : [{ text }]),
    ]
  }

  return { name, images, opening, followUps: followUps.map(([message]) => message), reply }
}

export type ScriptedThread = ReturnType<typeof scriptedThread>
