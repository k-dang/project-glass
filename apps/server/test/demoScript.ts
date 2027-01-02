import type { Image } from "@glass/contracts"
import { Option, Predicate, Schema } from "effect"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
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
  readonly ran?: (folder: string) => string
}

interface Step {
  readonly thinking?: string
  readonly tools?: ReadonlyArray<Tool> | ((results: ReadonlyArray<string>) => ReadonlyArray<Tool>)
  readonly text?: string
}

export type ScriptedTurn = readonly [message: string, steps: ReadonlyArray<Step>]

export const bash = (command: string, ran?: Tool["ran"]): Tool => ({
  name: "bash",
  arguments: { command },
  ...(ran && { ran }),
})

export const printed =
  (...output: ReadonlyArray<string>) =>
  () =>
    lines(...output, "")

const listing = (...files: ReadonlyArray<readonly [name: string, bytes: number]>) => [
  "total 2",
  ...[".", ".."].map((name) => `drwxr-xr-x 1 demo demo   0 Jan  1 09:00 ${name}`),
  ...files.map(
    ([name, bytes]) => `-rw-r--r-- 1 demo demo ${String(bytes).padStart(3)} Jan  1 09:00 ${name}`,
  ),
]

export const freshWorktree = listing([".git", 171], ["README.md", 14])

export const read = (path: string): Tool => ({
  name: "read",
  arguments: { path },
  ran: (folder) => readFileSync(join(folder, path), "utf8"),
})

export const write = (path: string, content: string): Tool => ({
  name: "write",
  arguments: { path, content },
  ran: (folder) => {
    const file = join(folder, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, content)

    return `Successfully wrote to ${path}`
  },
})

export const edit = (path: string, edits: Array<{ oldText: string; newText: string }>): Tool => ({
  name: "edit",
  arguments: { path, edits },
  ran: (folder) => {
    const file = join(folder, path)

    const edited = edits.reduce(
      (text, { oldText, newText }) => {
        if (!text.includes(oldText)) throw new Error(`${path} has no "${oldText}"`)

        return text.replace(oldText, () => newText)
      },
      readFileSync(file, "utf8"),
    )

    writeFileSync(file, edited)

    return `Successfully replaced ${edits.length} block(s) in ${path}.`
  },
})

export const glassTool = (name: string, args: Schema.JsonObject): Tool => ({
  name: `${GLASS_MCP_PREFIX}${name}`,
  arguments: args,
})

export const idOf = (name: string) => `{{${name}}}`

export const threadLink = (words: string, name: string) =>
  `[${words}](glass://thread/${idOf(name)})`

const decodeMade = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      thread: Schema.Struct({ id: Schema.String, name: Schema.String }),
    }),
  ),
)

export const decodeToolArguments = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.JsonObject),
)

export const withThreadIds = (
  deltas: ReadonlyArray<FakeModelDelta>,
  { messages }: FakeModelRequest,
): ReadonlyArray<FakeModelDelta> => {
  const ids = new Map(
    messages
      .filter(({ role }) => role === "tool")
      .flatMap((result) => Option.toArray(decodeMade(textOf(result))))
      .map(({ thread }) => [thread.name, thread.id] as const),
  )

  const fill = (text: string) =>
    text.replace(/\{\{(.+?)\}\}/g, (_, name: string) => ids.get(name) ?? name)

  const fillArguments = (args: Schema.JsonObject) => decodeToolArguments(fill(JSON.stringify(args)))

  return deltas.map((delta) => {
    if ("text" in delta) return { text: fill(delta.text) }

    return "toolCall" in delta
      ? { toolCall: { ...delta.toolCall, arguments: fillArguments(delta.toolCall.arguments) } }
      : delta
  })
}

export const lines = (...parts: ReadonlyArray<string>) => parts.join("\n")

export const slowReply = `Working through it one step at a time. ${Array.from(
  { length: 12 },
  (_, step) => `Step ${step + 1} looks fine.`,
).join(" ")} All done.`

export const scriptedThread = ({
  name,
  images = () => [],
  turns,
  startingWith = [],
}: {
  readonly name: string
  readonly images?: () => ReadonlyArray<Image>
  readonly turns: readonly [ScriptedTurn, ...ReadonlyArray<ScriptedTurn>]
  readonly startingWith?: ReadonlyArray<ScriptedTurn>
}) => {
  const [[opening], ...followUps] = turns
  const scripts = new Map(turns)

  const reply = (input: FakeModelRequest): ReadonlyArray<FakeModelDelta> | undefined => {
    const { messages } = input
    const asked = askedIndex(input)
    const askedText = textOf(messages[asked]).split("\n\n<glass_mandate>")[0]!

    const steps =
      scripts.get(askedText) ??
      (askedText.includes(opening) ? scripts.get(opening) : undefined) ??
      startingWith.find(([start]) => askedText.startsWith(start))?.[1]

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
