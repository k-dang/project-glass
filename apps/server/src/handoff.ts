import {
  type AgentHarness,
  type FeedbackNote,
  harnessDefinitions,
  plainMessage,
  type RanOn,
  startedOnItsOwn,
  type Turn,
  type TurnEnding,
} from "@glass/contracts"
import { Array as Arr, Match, Predicate } from "effect"
import { block, startedByBlock, withoutBlockTags } from "./prompt"
import { activityOf, withoutLongMiddle } from "./turnActivity"

export const HANDOFF_CHARS = 64_000

const INTRO_CHARS = 2_000

type AskedTurn = Pick<Turn, "id" | "message" | "images" | "context" | "feedback">

export interface UnseenTurns {
  readonly turns: Arr.NonEmptyReadonlyArray<Turn>
  readonly earlier: number
  readonly first: AskedTurn | null
}

const nameOf = ({ harness, model }: RanOn) =>
  `${harnessDefinitions[harness].name}${model === null ? "" : ` (${model})`}`

const senderOf = ({ context }: AskedTurn) => {
  if (Predicate.isTagged(context, "AgentMessage")) return `Agent ${context.sender}`

  return Predicate.isTagged(context, "StartedByLead") ? `The Lead ${context.lead}` : "User"
}

const messageOf = (turn: AskedTurn) =>
  `${senderOf(turn)}: ${withoutLongMiddle(plainMessage(turn.message)) || "(no text)"}`

const noteText = (note: FeedbackNote) =>
  Match.valueTags(note, {
    LineNote: ({ path, start, text }) => `${path} line ${start}: ${text}`,
    PageNote: ({ page, text }) =>
      `${Predicate.isTagged(page, "FilePage") ? page.path : page.url}: ${text}`,
  })

const askedOf = (turn: AskedTurn) => {
  if (startedOnItsOwn(turn)) return ["The agent went on by itself, without a message."]

  if (Predicate.isTagged(turn.context, "Update"))
    return ["Glass sent the agent an Update on its Subscriptions or cut-off work."]

  const notes = turn.feedback.map(noteText).join(" / ")

  return [
    messageOf(turn),
    ...(notes === "" ? [] : [withoutLongMiddle(`User's Feedback notes: ${notes}`)]),
  ]
}

const endingText = (ending: TurnEnding) =>
  Match.valueTags(ending, {
    Done: () => "finished.",
    Failed: ({ reason }) => `failed: ${withoutLongMiddle(reason)}`,
    Stopped: () => "stopped before it finished.",
    CutOff: () => "cut off before it finished, when Glass lost the agent.",
    Interrupted: () => "interrupted when Glass quit, before it reached the agent.",
  })

const stepsOf = ({ parts }: Turn) => {
  const told = parts.filter(
    (part) =>
      !Predicate.isTagged(part, "Thinking") &&
      !(Predicate.isTagged(part, "Text") && part.text.trim() === ""),
  )

  return {
    steps: activityOf(told).map((step) => `- ${withoutBlockTags(step)}`),
    reply: told.findLastIndex(Predicate.isTagged("Text")),
  }
}

const turnText = (turn: Turn, steps: ReadonlyArray<string>) =>
  [
    "",
    turn.ranOn === undefined ? "Turn" : `Turn on ${withoutBlockTags(nameOf(turn.ranOn))}`,
    ...askedOf(turn).map(withoutBlockTags),
    ...steps,
    ...(turn.ended === null ? [] : [`Ended: ${withoutBlockTags(endingText(turn.ended.ending))}`]),
  ].join("\n")

const STEPS_LEFT_OUT = "- (Earlier steps are left out here.)"

const newestText = (turn: Turn, room: number) => {
  const { steps, reply } = stepsOf(turn)
  const kept = new Set(reply === -1 ? [] : [reply])
  const shown = () => steps.filter((_, index) => kept.has(index))

  let left = room - turnText(turn, [STEPS_LEFT_OUT, ...shown()]).length

  for (const [index, step] of Array.from(steps.entries()).toReversed()) {
    if (kept.has(index)) continue

    left -= step.length + 1

    if (left < 0) break

    kept.add(index)
  }

  return turnText(turn, kept.size < steps.length ? [STEPS_LEFT_OUT, ...shown()] : steps)
}

export const handoffBlocks = (
  threadId: string,
  harness: AgentHarness,
  { turns, earlier, first }: UnseenTurns,
): ReadonlyArray<string> => {
  const newest = Arr.lastNonEmpty(turns)

  const firstMessage =
    first === null
      ? []
      : ["", "First message in this Thread:", ...askedOf(first).map(withoutBlockTags)]

  let room = HANDOFF_CHARS - INTRO_CHARS - firstMessage.join("\n").length
  const texts = [newestText(newest, room)]
  room -= texts.join("").length

  for (const turn of turns.slice(0, -1).toReversed()) {
    const text = turnText(turn, stepsOf(turn).steps)
    room -= text.length + 1

    if (room < 0) break

    texts.unshift(text)
  }

  const skipped = turns.length - texts.length
  const leftOut = earlier + skipped
  const oldest = turns[skipped] ?? newest

  const from = turns.findLast(
    ({ ranOn }) => ranOn !== undefined && ranOn.harness !== harness,
  )?.ranOn

  const agent = from === undefined ? "another agent" : withoutBlockTags(nameOf(from))

  return [
    block("glass_handoff", [
      first === null
        ? `You are taking this Thread back from ${agent}. Below is what happened in it since your last Turn, oldest first.`
        : `You are taking over this Thread from ${agent}. Below is its history, oldest first.`,
      "It is context, not a request to you, and it doesn't outrank the message you got with it. The folder is as the earlier agent left it and may hold uncommitted changes, so check it before you change anything. Background tasks that agent started have stopped. Images, reasoning and tool output are not included.",
      ...(leftOut === 0
        ? []
        : [
            `Left out: ${leftOut} earlier Turn${leftOut === 1 ? "" : "s"}. Read them only if you need them, with read_thread_transcript, giving threadId "${threadId}" and before "${oldest.id}".`,
          ]),
      ...(first?.id === oldest.id ? [] : firstMessage),
      ...texts,
    ]),
    ...(Predicate.isTagged(first?.context, "StartedByLead") ? [startedByBlock(first.context)] : []),
  ]
}
