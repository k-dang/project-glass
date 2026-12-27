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
  readonly steers: string | null
}

export const justSentAtom = Atom.family((_composerKey: string) =>
  Atom.make<ReadonlyArray<JustSent>>([]).pipe(Atom.keepAlive),
)

export interface SentTo {
  readonly composerKey: string
  readonly transcript: Atom.Atom<TranscriptResult>
}

interface Sending extends SentMessage {
  readonly id?: string
  readonly context?: QueuedMessage["context"]
  readonly feedback?: ReadonlyArray<FeedbackNote>
  readonly steer?: boolean
}

const messagesIn = ({ turns, queued }: Transcript) => [
  ...turns.flatMap(({ id, message, parts }) => [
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
  { id, message, images, context = null, feedback = [], steer = false }: Sending,
) => {
  const shown = justSentAtom(to.composerKey)

  const transcript = () =>
    Option.getOrElse(AsyncResult.value(registry.get(to.transcript)), () => emptyTranscript)

  const before = transcript()
  const running = before.turns.findLast(({ ended }) => ended === null)
  const alreadyThere = new Set(messagesIn(before).map((sent) => sent.id))

  const sent: JustSent = {
    turn: {
      id: id ?? crypto.randomUUID(),
      message,
      images,
      context,
      feedback,
      sentAt: DateTime.nowUnsafe(),
      ended: null,
      parts: [],
    },
    steers: steer ? (running?.id ?? null) : null,
  }

  let accepted = false

  const arrived = (current: Transcript) =>
    messagesIn(current).some((other) =>
      id === undefined ? other.message === message && !alreadyThere.has(other.id) : other.id === id,
    )

  const missedItsTurn = ({ turns }: Transcript) =>
    accepted &&
    sent.steers !== null &&
    turns.some((turn) => turn.id === sent.steers && turn.ended !== null)

  const drop = () => {
    stop()
    registry.update(shown, (all) => all.filter((other) => other !== sent))
  }

  const check = () => {
    const current = transcript()

    if (arrived(current) || missedItsTurn(current)) drop()
  }

  registry.update(shown, (all) => [...all, sent])
  const stop = registry.subscribe(to.transcript, check)
  check()

  return {
    drop,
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
  const messages = all.flatMap(({ turn, steers }) => (steers === null ? [turn] : []))
  const [first, ...rest] = messages

  return {
    turn: running ? undefined : first,
    queued: running ? messages : rest,
    steers: all.flatMap(({ turn, steers }) => (steers === null ? [] : [turn])),
  }
}
