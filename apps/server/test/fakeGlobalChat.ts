import { localPlace } from "@glass/contracts"
import type { Schema } from "effect"
import { PI_QUESTION_TOOL } from "../src/agentHost/piQuestionTool.ts"
import {
  type FakeModelDelta,
  type FakeModelRequest,
  lastUserText,
  textOf,
  toolNames,
  wantsQuestion,
} from "./fakeModelProvider.ts"

export const isGlobalChat = (input: FakeModelRequest) => {
  const tools = toolNames(input)

  return tools.includes(PI_QUESTION_TOOL) && !tools.includes("bash")
}

export const globalChatReply = (input: FakeModelRequest): ReadonlyArray<FakeModelDelta> => {
  const last = input.messages.at(-1)

  if (last?.role === "tool") return [{ text: `The fake model saw: ${textOf(last).slice(0, 200)}` }]

  const words = lastUserText(input)

  const call = (name: string, args: Schema.JsonObject): ReadonlyArray<FakeModelDelta> => [
    { toolCall: { id: `call-${input.messages.length}`, name, arguments: args } },
  ]

  const viewed = /viewing PR ([\w-]+)\/([\w.-]+)#(\d+) at Revision base (\w+), head (\w+)\./.exec(
    words,
  )

  if (viewed !== null && /\bthis PR\b/i.test(words)) {
    const [, owner = "", repo = "", number = "", base = "", head = ""] = viewed

    return call("mcp__glass__read_pull_request", {
      pullRequest: { owner, repo, number: Number(number) },
      revision: { base, head },
    })
  }

  const delegated = /^Start a Thread in ([\w-]+)\/([\w.-]+) from (\S+): (.+)$/m.exec(words)

  if (delegated !== null) {
    const [, owner = "", repo = "", baseBranch = "", message = ""] = delegated

    return call("mcp__glass__create_thread", {
      repository: { owner, repo },
      baseBranch,
      place: localPlace,
      harness: "claude-code",
      model: null,
      effort: null,
      message,
    })
  }

  const asked = /^Call (\w+) with (\{.*\})$/m.exec(words)

  if (asked !== null) {
    const [, tool = "", args = ""] = asked

    return call(`mcp__glass__${tool}`, JSON.parse(args))
  }

  if (wantsQuestion(words))
    return call(PI_QUESTION_TOOL, {
      question: "Which files should I look at?",
      options: ["Only the README", "Everything"],
    })

  return [{ text: `Fake reply to: ${words.split("\n")[0]}` }]
}
