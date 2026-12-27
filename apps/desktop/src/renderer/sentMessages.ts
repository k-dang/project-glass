import {
  emptyTranscript,
  type FeedbackNote,
  type QueuedMessage,
  type SentMessage,
  type Transcript,
  type Turn,
} from "@glass/contracts"
import { DateTime, Effect, Exit, Option, Predicate } from "effect"
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity"
import type { TranscriptResult } from "./threadsArea"

export interface JustSent {
  readonly turn: Turn & QueuedMessage
  readonly steers: boolean
}

export const justSentAtom = Atom.family((_composerKey: string) =>
  Atom.make<ReadonlyArray<JustSent>>([]).pipe(Atom.keepAlive),
)

export interface SentTo {
  readonly composerKey: string
  readonly transcript: Atom.Atom<TranscriptResult>
}

interface Sending extends SentMessage {
  readonly messageId?: string
  readonly queuedId?: string
  readonly context?: QueuedMessage["context"]
  readonly feedback?: ReadonlyArray<FeedbackNote>
}

const hasMessage = ({ turns, queued }: Transcript, id: string) =>
  turns.some((turn) => turn.id === id) || queued.some((message) => message.id === id)

const transcriptOf = (registry: AtomRegistry.AtomRegistry, to: SentTo) =>
  Option.getOrElse(AsyncResult.value(registry.get(to.transcript)), () => emptyTranscript)

const countSince = ({ turns, queued }: Transcript, before: Transcript, message: string) => {
  const turnId = before.turns.at(-1)?.id

  const since = turns.slice(
    Math.max(
      0,
      turns.findIndex(({ id }) => id === turnId),
    ),
  )

  return [
    ...since.flatMap((turn) => [
      turn,
      ...turn.parts.filter((part) => Predicate.isTagged(part, "Steer")),
    ]),
    ...queued.filter(({ id }) => before.queued.every((earlier) => earlier.id !== id)),
  ].filter((other) => other.message === message).length
}

const textArrival = (before: Transcript, message: string) => {
  const count = countSince(before, before, message)

  return (current: Transcript) => countSince(current, before, message) > count
}

export const showSent = (
  registry: AtomRegistry.AtomRegistry,
  to: SentTo,
  { messageId, queuedId, message, images, context = null, feedback = [] }: Sending,
) => {
  const shown = justSentAtom(to.composerKey)

  const before = transcriptOf(registry, to)
  const lastTurn = before.turns.at(-1)

  const turn = {
    id: messageId ?? queuedId ?? crypto.randomUUID(),
    message,
    images,
    context,
    feedback,
    sentAt: DateTime.nowUnsafe(),
    ended: null,
    parts: [],
  }

  const steers = messageId === undefined && lastTurn?.ended === null

  const arrived =
    messageId === undefined
      ? textArrival(before, message)
      : (current: Transcript) => hasMessage(current, messageId)

  let accepted = false

  const missedItsTurn = ({ turns }: Transcript) =>
    steers && accepted && turns.some(({ id, ended }) => id === lastTurn.id && ended !== null)

  registry.update(shown, (all) => [...all, { turn, steers }])

  const drop = () => {
    stop()
    registry.update(shown, (all) => all.filter((sent) => sent.turn !== turn))
  }

  const check = () => {
    const current = transcriptOf(registry, to)

    if (arrived(current) || missedItsTurn(current)) drop()
  }

  const stop = registry.subscribe(to.transcript, check)
  check()

  return {
    drop,
    accept: () => {
      accepted = true
    },
  }
}

export const showWhileSending = <A, E, R>(
  registry: AtomRegistry.AtomRegistry,
  to: SentTo,
  sending: Sending,
  send: Effect.Effect<A, E, R>,
) =>
  Effect.suspend(() => {
    const shown = showSent(registry, to, sending)

    return send.pipe(
      Effect.onExit((exit) => Effect.sync(Exit.isSuccess(exit) ? shown.accept : shown.drop)),
    )
  })

export const showWhileSendingQueued = <A, E, R>(
  registry: AtomRegistry.AtomRegistry,
  to: SentTo,
  queuedId: string,
  send: Effect.Effect<A, E, R>,
) =>
  Effect.suspend(() => {
    const { turns, queued } = transcriptOf(registry, to)

    const steered =
      turns.at(-1)?.ended === null ? queued.find(({ id }) => id === queuedId) : undefined

    return steered === undefined
      ? send
      : showWhileSending(registry, to, { ...steered, queuedId }, send)
  })

export const placeJustSent = (all: ReadonlyArray<JustSent>, running: boolean) => {
  const messages = all.flatMap(({ turn, steers }) => (steers ? [] : [turn]))
  const [first, ...rest] = messages

  return {
    turn: running ? undefined : first,
    queued: running ? messages : rest,
    steers: all.flatMap(({ turn, steers }) => (steers ? [turn] : [])),
  }
}
