import { backgroundReplyText, plainMessage, type QuestionReply, type Turn } from "@glass/contracts"
import { Match, Predicate } from "effect"

const MAX_TEXT_CHARS = 4_000

export const withoutLongMiddle = (text: string) =>
  text.length > MAX_TEXT_CHARS
    ? `${text.slice(0, MAX_TEXT_CHARS / 2)}… (cut short) …${text.slice(-MAX_TEXT_CHARS / 2)}`
    : text

const MAX_LAST_MESSAGE_CHARS = 10_000

const CUT_SHORT = "… (cut short)"

export const withoutLongEnd = (message: string) =>
  message.length > MAX_LAST_MESSAGE_CHARS
    ? `${message.slice(0, MAX_LAST_MESSAGE_CHARS)}${CUT_SHORT}`
    : message

export const isCutShort = (message: string) => message.endsWith(CUT_SHORT)

const answerText = (answer: QuestionReply | undefined) => {
  if (answer === undefined) return ""

  const given = [...answer.chosen, ...(answer.text === null ? [] : [answer.text])]

  return given.length === 0 ? " → (no answer)" : ` → ${given.join(", ")}`
}

export const activityOf = (parts: Turn["parts"], lastMessageWhole = false) => {
  const whole = lastMessageWhole
    ? parts.findLast((part) => Predicate.isTagged(part, "Text") && part.text.trim() !== "")
    : undefined

  return parts.map((part) =>
    Match.value(part).pipe(
      Match.tagsExhaustive({
        Text: ({ text }) => (part === whole ? text : withoutLongMiddle(text)),
        Thinking: () => "(thought)",
        ToolCall: ({ name, inputSummary, status }) =>
          `Tool ${name} ${status}${inputSummary === "" ? "" : `: ${withoutLongMiddle(inputSummary)}`}`,
        Steer: ({ message, context }) =>
          `${Predicate.isTagged(context, "AgentMessage") ? `Agent ${context.sender}` : "User"} steered: ${withoutLongMiddle(plainMessage(message))}`,
        PermissionRequest: ({ toolName, inputSummary, status }) =>
          `Permission request for ${toolName} (${withoutLongMiddle(inputSummary)}): ${status}`,
        Question: ({ questions, status, answers, answeredBy }) =>
          `Question (${status}${answeredBy === undefined ? "" : ` by the Lead ${answeredBy}`}): ${withoutLongMiddle(
            questions
              .map(({ question }, index) => `${question}${answerText(answers?.[index])}`)
              .join(" / "),
          )}`,
        BackgroundReply: backgroundReplyText,
      }),
    ),
  )
}
