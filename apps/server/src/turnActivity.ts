import { backgroundReplyText, plainMessage, type Turn } from "@glass/contracts"
import { Match, Predicate } from "effect"

const MAX_TEXT_CHARS = 4_000

export const withoutLongMiddle = (text: string) =>
  text.length > MAX_TEXT_CHARS
    ? `${text.slice(0, MAX_TEXT_CHARS / 2)}… (cut short) …${text.slice(-MAX_TEXT_CHARS / 2)}`
    : text

export const activityOf = (parts: Turn["parts"]) =>
  parts.map((part) =>
    Match.value(part).pipe(
      Match.tagsExhaustive({
        Text: ({ text }) => withoutLongMiddle(text),
        Thinking: () => "(thought)",
        ToolCall: ({ name, inputSummary, status }) =>
          `Tool ${name} ${status}${inputSummary === "" ? "" : `: ${inputSummary}`}`,
        Steer: ({ message, context }) =>
          `${Predicate.isTagged(context, "AgentMessage") ? `Agent ${context.sender}` : "User"} steered: ${withoutLongMiddle(plainMessage(message))}`,
        PermissionRequest: ({ toolName, inputSummary, status }) =>
          `Permission request for ${toolName} (${inputSummary}): ${status}`,
        Question: ({ questions, status, answeredBy }) =>
          `Question (${status}${answeredBy === undefined ? "" : ` by the Lead ${answeredBy}`}): ${questions.map(({ question }) => question).join(" / ")}`,
        BackgroundReply: backgroundReplyText,
      }),
    ),
  )
