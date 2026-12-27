import type { FeedbackNote, QueuedMessage, TurnEnding, TurnMessage } from "@glass/contracts"
import { Match, Predicate } from "effect"

export interface ThreadState {
  readonly running: string | null
  readonly queued: ReadonlyArray<QueuedMessage>
}

export type ThreadEvent =
  | { readonly type: "send" | "steerReturned"; readonly message: QueuedMessage }
  | {
      readonly type: "startIfIdle"
      readonly message: StartingTurn
      readonly aheadOfQueued: boolean
    }
  | { readonly type: "sendQueued" | "cancelQueued"; readonly queuedId: string }
  | { readonly type: "cancelQueuedFrom"; readonly threadId: string }
  | {
      readonly type: "turnEnded"
      readonly ending: TurnEnding
      readonly requeued: ReadonlyArray<QueuedMessage>
      readonly whileStopping: boolean
    }

export type StartingTurn = Omit<QueuedMessage, "context"> &
  Pick<TurnMessage, "context"> & { readonly redelivers: boolean }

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

const startSent = (message: QueuedMessage): ThreadWrite => ({
  type: "startTurn",
  message: { ...message, redelivers: false },
})

const startQueued = (queued: QueuedMessage): ThreadStep => ({
  outcome: { type: "started" },
  writes: [{ type: "dequeue", queuedId: queued.id }, startSent(queued)],
})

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
          ? { outcome: { type: "started" }, writes: [startSent(message)] }
          : { outcome: { type: "queued" }, writes: [{ type: "enqueue", message }] },
      steerReturned: ({ message }) =>
        state.running === null
          ? { outcome: { type: "started" }, writes: [startSent(message)] }
          : { outcome: { type: "queued" }, writes: [{ type: "prepend", messages: [message] }] },
      sendQueued: ({ queuedId }) => {
        const chosen = state.queued.find(({ id }) => id === queuedId)

        if (chosen === undefined) return unchanged

        if (state.running === null) return startQueued(chosen)

        return chosen.feedback.length > 0
          ? { outcome: { type: "busy" }, writes: [] }
          : {
              outcome: { type: "steering", message: chosen },
              writes: [{ type: "dequeue", queuedId }],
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
        if (requeued.length > 0)
          return { outcome: { type: "queued" }, writes: [{ type: "prepend", messages: requeued }] }

        const [head] = state.queued

        return !whileStopping &&
          state.running === null &&
          head !== undefined &&
          (Predicate.isTagged(ending, "Done") || Predicate.isTagged(ending, "Failed"))
          ? startQueued(head)
          : unchanged
      },
    }),
  )
