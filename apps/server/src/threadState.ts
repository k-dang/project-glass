import {
  type FeedbackNote,
  isHandoffMessage,
  type QueuedMessage,
  type TurnEnding,
  type TurnMessage,
} from "@glass/contracts"
import { Match, Predicate } from "effect"

export interface ThreadState {
  readonly running: string | null
  readonly queued: ReadonlyArray<QueuedMessage>
}

export type ThreadEvent =
  | { readonly type: "send"; readonly message: QueuedMessage }
  | {
      readonly type: "handOff"
      readonly message: QueuedMessage
      readonly threadId: string
      readonly turnId: string
    }
  | {
      readonly type: "startIfIdle"
      readonly message: StartingTurn
      readonly aheadOfQueued: boolean
    }
  | { readonly type: "sendQueued"; readonly queuedId: string; readonly threadId: string }
  | { readonly type: "cancelQueued"; readonly queuedId: string }
  | { readonly type: "cancelQueuedFrom"; readonly threadId: string }
  | {
      readonly type: "turnEnded"
      readonly ending: TurnEnding
      readonly requeued: ReadonlyArray<QueuedMessage>
      readonly whileStopping: boolean
    }
  | {
      readonly type: "steerReturned"
      readonly message: QueuedMessage
      readonly mayHaveArrived: boolean
      readonly lastEnding: TurnEnding | null
      readonly whileStopping: boolean
    }

export type StartingTurn = Omit<QueuedMessage, "context"> & Pick<TurnMessage, "context">

export type ThreadWrite =
  | { readonly type: "startTurn"; readonly message: StartingTurn }
  | { readonly type: "enqueue"; readonly message: QueuedMessage }
  | { readonly type: "prepend"; readonly messages: ReadonlyArray<QueuedMessage> }
  | { readonly type: "dequeue"; readonly queuedId: string }

export interface CanceledFrom {
  readonly canceled: number
  readonly stillQueued: number
}

type StepOutcome =
  | { readonly type: "started" | "queued" | "busy" | "unchanged" }
  | { readonly type: "steering"; readonly message: QueuedMessage }
  | { readonly type: "canceled"; readonly feedback: ReadonlyArray<FeedbackNote> }
  | ({ readonly type: "canceledFrom" } & CanceledFrom)

export interface ThreadStep {
  readonly outcome: StepOutcome
  readonly writes: ReadonlyArray<ThreadWrite>
}

const unchanged: ThreadStep = { outcome: { type: "unchanged" }, writes: [] }

const startQueued = (queued: QueuedMessage): ThreadStep => ({
  outcome: { type: "started" },
  writes: [
    { type: "dequeue", queuedId: queued.id },
    { type: "startTurn", message: queued },
  ],
})

export const staysQueuedUntilTaken = ({ context }: Pick<QueuedMessage, "context">) =>
  Predicate.isTagged(context, "QuestionAnswered")

const startsNext = (ending: TurnEnding | null, whileStopping: boolean) =>
  !whileStopping && (Predicate.isTagged(ending, "Done") || Predicate.isTagged(ending, "Failed"))

export const toRequeue = <Message extends Pick<QueuedMessage, "context">>(
  handedBack: ReadonlyArray<Message>,
) => handedBack.filter((message) => !staysQueuedUntilTaken(message))

export const stepThread = (state: ThreadState, event: ThreadEvent): ThreadStep =>
  Match.value(event).pipe(
    Match.withReturnType<ThreadStep>(),
    Match.discriminatorsExhaustive("type")({
      startIfIdle: ({ message, aheadOfQueued }) =>
        state.running === null && (aheadOfQueued || state.queued.length === 0)
          ? { outcome: { type: "started" }, writes: [{ type: "startTurn", message }] }
          : { outcome: { type: "busy" }, writes: [] },
      send: ({ message }) =>
        state.running === null
          ? { outcome: { type: "started" }, writes: [{ type: "startTurn", message }] }
          : { outcome: { type: "queued" }, writes: [{ type: "enqueue", message }] },
      handOff: ({ message, threadId, turnId }) =>
        state.running === turnId
          ? {
              outcome: { type: "queued" },
              writes: [
                ...state.queued
                  .filter((queued) => isHandoffMessage(queued, threadId))
                  .map(({ id }) => ({ type: "dequeue" as const, queuedId: id })),
                { type: "prepend", messages: [message] },
              ],
            }
          : unchanged,
      sendQueued: ({ queuedId, threadId }) => {
        const chosen = state.queued.find(({ id }) => id === queuedId)

        if (chosen === undefined) return unchanged

        if (state.running === null) return startQueued(chosen)

        return chosen.feedback.length > 0 || isHandoffMessage(chosen, threadId)
          ? { outcome: { type: "busy" }, writes: [] }
          : {
              outcome: { type: "steering", message: chosen },
              writes: staysQueuedUntilTaken(chosen) ? [] : [{ type: "dequeue", queuedId }],
            }
      },
      cancelQueued: ({ queuedId }) => {
        const canceled = state.queued.find(({ id }) => id === queuedId)

        return canceled === undefined
          ? unchanged
          : {
              outcome: { type: "canceled", feedback: canceled.feedback },
              writes: [{ type: "dequeue", queuedId }],
            }
      },
      cancelQueuedFrom: ({ threadId }) => {
        const theirs = state.queued.filter(
          ({ context }) =>
            Predicate.isTagged(context, "AgentMessage") && context.threadId === threadId,
        )

        return {
          outcome: {
            type: "canceledFrom",
            canceled: theirs.length,
            stillQueued: state.queued.length - theirs.length,
          },
          writes: theirs.map(({ id }) => ({ type: "dequeue", queuedId: id })),
        }
      },
      turnEnded: ({ ending, requeued, whileStopping }) => {
        const missing = toRequeue(requeued)

        if (missing.length > 0)
          return { outcome: { type: "queued" }, writes: [{ type: "prepend", messages: missing }] }

        const [head] = state.queued

        return state.running === null && head !== undefined && startsNext(ending, whileStopping)
          ? startQueued(head)
          : unchanged
      },
      steerReturned: ({ message, mayHaveArrived, lastEnding, whileStopping }) =>
        state.running === null &&
        state.queued.length === 0 &&
        !mayHaveArrived &&
        startsNext(lastEnding, whileStopping)
          ? { outcome: { type: "started" }, writes: [{ type: "startTurn", message }] }
          : { outcome: { type: "queued" }, writes: [{ type: "prepend", messages: [message] }] },
    }),
  )
