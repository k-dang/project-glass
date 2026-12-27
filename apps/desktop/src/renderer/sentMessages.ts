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
  readonly context?: QueuedMessage["context"]
  readonly feedback?: ReadonlyArray<FeedbackNote>
}

export const dropSent = (
  registry: AtomRegistry.AtomRegistry,
  composerKey: string,
  messageId: string,
) =>
  registry.update(justSentAtom(composerKey), (all) =>
    all.filter(({ turn }) => turn.id !== messageId),
  )

const hasMessage = ({ turns, queued }: Transcript, id: string) =>
  turns.some((turn) => turn.id === id) || queued.some((message) => message.id === id)

const messagesSince = ({ turns, queued }: Transcript, turnId: string | undefined) => [
  ...turns
    .slice(
      Math.max(
        0,
        turns.findIndex(({ id }) => id === turnId),
      ),
    )
    .flatMap(({ id, message, parts }) => [
      { id, message },
      ...parts.flatMap((part, index) =>
        Predicate.isTagged(part, "Steer") ? [{ id: `${id}/${index}`, message: part.message }] : [],
      ),
    ]),
  ...queued,
]

export const showSent = (
  registry: AtomRegistry.AtomRegistry,
  to: SentTo,
  { messageId, message, images, context = null, feedback = [] }: Sending,
) => {
  const shown = justSentAtom(to.composerKey)

  const transcript = () =>
    Option.getOrElse(AsyncResult.value(registry.get(to.transcript)), () => emptyTranscript)

  const before = transcript()
  const lastTurn = before.turns.at(-1)

  const turn = {
    id: messageId ?? crypto.randomUUID(),
    message,
    images,
    context,
    feedback,
    sentAt: DateTime.nowUnsafe(),
    ended: null,
    parts: [],
  }

  const steer = messageId === undefined

  const alreadyThere = new Set(steer ? messagesSince(before, lastTurn?.id).map(({ id }) => id) : [])

  let accepted = false

  const arrived = (current: Transcript) =>
    steer
      ? messagesSince(current, lastTurn?.id).some(
          (other) => other.message === message && !alreadyThere.has(other.id),
        )
      : hasMessage(current, turn.id)

  const missedItsTurn = ({ turns }: Transcript) =>
    steer && accepted && turns.some(({ id, ended }) => id === lastTurn?.id && ended !== null)

  const drop = () => dropSent(registry, to.composerKey, turn.id)

  const check = () => {
    const current = transcript()

    if (arrived(current) || missedItsTurn(current)) drop()

    if (!registry.get(shown).some((sent) => sent.turn === turn)) stop()
  }

  registry.update(shown, (all) => [...all, { turn, steers: steer && lastTurn?.ended === null }])
  const stop = registry.subscribe(to.transcript, check)
  check()

  return {
    drop: () => {
      stop()
      drop()
    },
    accept: () => {
      accepted = true
      check()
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

export const placeJustSent = (all: ReadonlyArray<JustSent>, running: boolean) => {
  const messages = all.flatMap(({ turn, steers }) => (steers ? [] : [turn]))
  const [first, ...rest] = messages

  return {
    turn: running ? undefined : first,
    queued: running ? messages : rest,
    steers: all.flatMap(({ turn, steers }) => (steers ? [turn] : [])),
  }
}
