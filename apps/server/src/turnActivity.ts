import {
  backgroundReplyText,
  type FeedbackNote,
  type PagePart,
  plainMessage,
  type QuestionReply,
  type Turn,
  type TurnContext,
  type TurnPart,
} from "@glass/contracts"
import { Match, Predicate } from "effect"

const MAX_TEXT_CHARS = 4_000

const CUT_MIDDLE = "… (cut short) …"

export const cutMiddle = (text: string, limit: number) =>
  text.length > limit
    ? `${text.slice(0, Math.ceil(limit / 2))}${CUT_MIDDLE}${text.slice(text.length - Math.floor(limit / 2))}`
    : text

export const withoutLongMiddle = (text: string) => cutMiddle(text, MAX_TEXT_CHARS)

export const hasCutMiddle = (text: string) => text.includes(CUT_MIDDLE)

export const MAX_TOLD_CHARS = 10_000

const CUT_SHORT = "… (cut short)"

export const withoutLongEnd = (message: string) =>
  message.length > MAX_TOLD_CHARS ? `${message.slice(0, MAX_TOLD_CHARS)}${CUT_SHORT}` : message

export const isCutShort = (message: string) => message.endsWith(CUT_SHORT)

const answerText = (answer: QuestionReply | undefined) => {
  if (answer === undefined) return ""

  const given = [...answer.chosen, ...(answer.text === null ? [] : [answer.text])]

  return given.length === 0 ? " → (no answer)" : ` → ${given.join(", ")}`
}

export const writerOf = (context: TurnContext | null) => {
  if (Predicate.isTagged(context, "AgentMessage")) return `Agent ${context.sender}`

  return Predicate.isTagged(context, "QuestionAnswered") && context.lead !== undefined
    ? `The Lead ${context.lead}`
    : "User"
}

const partText = (part: PagePart) => {
  const pointedAt = Match.valueTags(part, {
    PageText: ({ excerpt }) => `“${excerpt}”`,
    PageElement: ({ label }) => label,
  })

  return ` on ${pointedAt}${part.heading === null ? "" : ` under “${part.heading}”`}`
}

const noteText = (note: FeedbackNote) =>
  Match.valueTags(note, {
    LineNote: ({ path, start, text }) => `${path} line ${start}: ${text}`,
    PageNote: ({ page, part, text }) =>
      `${Predicate.isTagged(page, "FilePage") ? page.path : page.url}${partText(part)}: ${text}`,
  })

export const feedbackText = (notes: ReadonlyArray<FeedbackNote>) => notes.map(noteText).join(" / ")

export const activityOf = (
  parts: Turn["parts"],
  cut: (text: string, part: TurnPart) => string = withoutLongMiddle,
) =>
  parts.map((part) =>
    Match.value(part).pipe(
      Match.tagsExhaustive({
        Text: ({ text }) => cut(text, part),
        Thinking: () => "(thought)",
        ToolCall: ({ name, inputSummary, status }) =>
          `Tool ${name} ${status}${inputSummary === "" ? "" : `: ${cut(inputSummary, part)}`}`,
        Steer: ({ message, context }) =>
          `${writerOf(context)} steered: ${cut(plainMessage(message), part)}`,
        PermissionRequest: ({ toolName, inputSummary, status }) =>
          `Permission request for ${toolName} (${cut(inputSummary, part)}): ${status}`,
        Question: ({ questions, status, answers, answeredBy, async }) =>
          `Question (${async === true && status === "waiting" ? "still open, and its answer comes as a message" : status}${answeredBy === undefined ? "" : ` by the Lead ${answeredBy}`}): ${cut(
            questions
              .map(({ question }, index) => `${question}${answerText(answers?.[index])}`)
              .join(" / "),
            part,
          )}`,
        BackgroundReply: backgroundReplyText,
      }),
    ),
  )
