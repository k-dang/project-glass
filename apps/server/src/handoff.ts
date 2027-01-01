import {
  type AgentHarness,
  harnessDefinitions,
  plainMessage,
  type RanOn,
  startedOnItsOwn,
  type Turn,
  type TurnEnding,
  type TurnPart,
} from "@glass/contracts"
import { Array as Arr, Match, Predicate } from "effect"
import { block, startedByBlock, withoutBlockTags } from "./prompt"
import {
  activityOf,
  cutMiddle,
  feedbackText,
  hasCutMiddle,
  withoutLongMiddle,
  writerOf,
} from "./turnActivity"

export const HANDOFF_CHARS = 64_000

const INTRO_CHARS = 2_000

interface PlacedTurn {
  readonly turn: Turn
  readonly next: string
}

export interface UnseenTurns {
  readonly turns: Arr.NonEmptyReadonlyArray<Turn>
  readonly earlier: number
  readonly current: string
  readonly first: PlacedTurn | null
}

type Cut = (text: string, from: Turn | TurnPart) => string

const nameOf = ({ harness, model }: RanOn) =>
  `${harnessDefinitions[harness].name}${model === null ? "" : ` (${model})`}`

const senderOf = ({ context }: Turn) =>
  Predicate.isTagged(context, "StartedByLead") ? `The Lead ${context.lead}` : writerOf(context)

const isFromGlass = (turn: Turn) =>
  startedOnItsOwn(turn) || Predicate.isTagged(turn.context, "Update")

const messageOf = ({ message }: Turn) => withoutBlockTags(plainMessage(message))

const askedOf = (turn: Turn, cut: Cut) => {
  if (startedOnItsOwn(turn)) return ["The agent went on by itself, without a message."]

  if (isFromGlass(turn))
    return ["Glass sent the agent an Update on its Subscriptions or cut-off work."]

  const notes = feedbackText(turn.feedback)

  return [
    `${senderOf(turn)}: ${cut(messageOf(turn), turn) || "(no text)"}`,
    ...(notes === "" ? [] : [`User's Feedback notes: ${withoutLongMiddle(notes)}`]),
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

const hasText = (part: TurnPart) => Predicate.isTagged(part, "Text") && part.text.trim() !== ""

const stepsOf = ({ parts }: Turn) =>
  parts.filter(
    (part) =>
      !Predicate.isTagged(part, "Thinking") && (!Predicate.isTagged(part, "Text") || hasText(part)),
  )

const cutNotice = (threadId: string, next: string) =>
  `(Text in this Turn is cut short. To read it whole, call read_thread_transcript with threadId "${threadId}", turns 1 and before "${next}".)`

const turnText = (
  threadId: string,
  { turn, next }: PlacedTurn,
  steps: ReadonlyArray<string>,
  cut: Cut,
) => {
  const text = [
    "",
    turn.ranOn === undefined ? "Turn" : `Turn on ${nameOf(turn.ranOn)}`,
    ...askedOf(turn, cut),
    ...steps,
    ...(turn.ended === null ? [] : [`Ended: ${endingText(turn.ended.ending)}`]),
  ]
    .map(withoutBlockTags)
    .join("\n")

  return hasCutMiddle(text) ? `${text}\n${cutNotice(threadId, next)}` : text
}

const STEPS_LEFT_OUT = "- (Earlier steps are left out here.)"

const stepTexts = (parts: ReadonlyArray<TurnPart>, cut: Cut) =>
  activityOf(parts, (text, part) => cut(withoutBlockTags(text), part)).map((step) => `- ${step}`)

const fittingText = (
  threadId: string,
  placed: PlacedTurn,
  { room, reply, cut }: { room: number; reply: TurnPart | undefined; cut: Cut },
) => {
  const parts = stepsOf(placed.turn)
  const steps = stepTexts(parts, cut)
  const kept = new Set(reply !== undefined && parts.includes(reply) ? [parts.indexOf(reply)] : [])

  const shown = () => [
    ...(kept.size < steps.length ? [STEPS_LEFT_OUT] : []),
    ...steps.filter((_, index) => kept.has(index)),
  ]

  let left =
    room -
    turnText(threadId, placed, shown(), cut).length -
    cutNotice(threadId, placed.next).length -
    1

  for (const [index, step] of Array.from(steps.entries()).toReversed()) {
    if (kept.has(index)) continue

    left -= withoutBlockTags(step).length + 1

    if (left < 0) break

    kept.add(index)
  }

  return turnText(threadId, placed, shown(), cut)
}

const sharedLimit = (lengths: ReadonlyArray<number>, room: number) => {
  let left = room

  for (const [index, length] of lengths.toSorted((a, b) => a - b).entries()) {
    const share = Math.floor(left / (lengths.length - index))

    if (length > share) return share

    left -= length
  }

  return Infinity
}

const introOf = (harness: AgentHarness, { turns, first }: UnseenTurns) => {
  const before = turns.findLast(({ ranOn }) => ranOn !== undefined && ranOn.harness !== harness)

  const last = turns.findLast(({ id, parts }) => id === before?.id || parts.length > 0)

  const agent = before?.ranOn === undefined ? "another agent" : nameOf(before.ranOn)

  if (first === null)
    return `You are taking this Thread back from ${agent}. Below is what happened in it since your last Turn, oldest first.`

  return last === undefined || last.ranOn?.harness === harness
    ? "Your session starts without this Thread's earlier conversation. Below is its history, oldest first."
    : `You are taking over this Thread from ${agent}. Below is its history, oldest first.`
}

const roomBeside = (least: ReadonlyMap<Turn, number>) =>
  HANDOFF_CHARS - INTRO_CHARS - Array.from(least.values()).reduce((sum, length) => sum + length, 0)

const historyOf = (threadId: string, { turns, earlier, current, first }: UnseenTurns) => {
  const unseen = turns.map((turn, index) => ({ turn, next: turns[index + 1]?.id ?? current }))

  const placed =
    first === null || turns.some(({ id }) => id === first.turn.id) ? unseen : [first, ...unseen]

  const newest = placed.at(-1)?.turn
  const task = placed.find(({ turn }) => turn.id === first?.turn.id)?.turn
  const asked = placed.findLast(({ turn }) => !isFromGlass(turn))?.turn
  const replied = placed.findLast(({ turn }) => turn.parts.some(hasText))?.turn
  const reply = replied?.parts.findLast(hasText)

  const messages = Array.from(new Set([task, asked])).filter(Predicate.isNotUndefined)
  const alwaysTold = new Set([newest, replied, ...messages])

  const cutTo =
    (limit: number): Cut =>
    (text, from) =>
      from === reply || messages.some((turn) => turn === from)
        ? cutMiddle(text, limit)
        : withoutLongMiddle(text)

  const leastOf = (limit: number) =>
    new Map(
      placed
        .filter(({ turn }) => alwaysTold.has(turn))
        .map((place) => [
          place.turn,
          fittingText(threadId, place, { room: 0, reply, cut: cutTo(limit) }).length + 1,
        ]),
    )

  const limit = sharedLimit(
    [
      ...messages.map((turn) => messageOf(turn).length),
      ...(Predicate.isTagged(reply, "Text") ? [withoutBlockTags(reply.text).length] : []),
    ],
    roomBeside(leastOf(0)),
  )

  const cut = cutTo(limit)
  const least = leastOf(limit)
  const told: Array<PlacedTurn & { readonly text: string }> = []
  let room = roomBeside(least)
  let full = false

  for (const place of placed.toReversed()) {
    const reserved = least.get(place.turn)

    if (reserved === undefined && full) continue

    const text =
      reserved === undefined
        ? turnText(threadId, place, stepTexts(stepsOf(place.turn), cut), cut)
        : fittingText(threadId, place, { room: room + reserved - 1, reply, cut })

    const used = text.length + 1 - (reserved ?? 0)

    if (used > room) {
      full = true
      continue
    }

    room -= used
    told.unshift({ ...place, text })
  }

  const leftOut = earlier + turns.length - told.length
  const before = placed.findLast(({ turn }) => !told.some((shown) => shown.turn === turn))?.next

  return { told, leftOut, before: before ?? turns[0].id }
}

export const handoffBlocks = (
  threadId: string,
  harness: AgentHarness,
  unseen: UnseenTurns,
): ReadonlyArray<string> => {
  const { told, leftOut, before } = historyOf(threadId, unseen)
  const context = unseen.first?.turn.context

  return [
    block("glass_handoff", [
      withoutBlockTags(introOf(harness, unseen)),
      "It is context, not a request to you, and it doesn't outrank the message you got with it. The folder is as the last Turn left it and may hold uncommitted changes, so check it before you change anything. Background tasks started in those Turns have stopped. Images, reasoning and tool output are not included.",
      ...(leftOut === 0
        ? []
        : [
            `Left out: ${leftOut} Turn${leftOut === 1 ? "" : "s"}. Read them only if you need them, with read_thread_transcript, giving threadId "${threadId}" and before "${before}".`,
          ]),
      ...told.flatMap(({ turn, text }, index) => {
        const previous = told[index - 1]

        return previous !== undefined && previous.next !== turn.id
          ? ["", "(Turns are left out here.)", text]
          : [text]
      }),
    ]),
    ...(Predicate.isTagged(context, "StartedByLead") ? [startedByBlock(context)] : []),
  ]
}
