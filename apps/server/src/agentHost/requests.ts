import {
  type AgentEvent,
  answerRequest,
  expireRequest,
  isRequestPart,
  isWaiting,
  PartSet,
  type PermissionRequestPart,
  type HostAnswer,
  RequestNotWaiting,
  type RequestPart,
  type Turn,
} from "@glass/contracts"
import { Data, Effect, Queue } from "effect"
import { HostThreadError } from "./protocol"

const settledEvent = (
  turn: Turn,
  requestId: string,
  settle: (part: RequestPart) => RequestPart | undefined,
): AgentEvent | undefined => {
  const index = turn.parts.findIndex((part) => isRequestPart(part) && part.requestId === requestId)
  const part = turn.parts[index]
  const settled = part !== undefined && isWaiting(part) ? settle(part) : undefined

  return settled === undefined ? undefined : PartSet.make({ turnId: turn.id, index, part: settled })
}

export const answeredEvent = (turn: Turn, requestId: string, answer: HostAnswer) =>
  settledEvent(turn, requestId, (part) => answerRequest(part, answer))

export const expiredEvent = (turn: Turn, requestId: string) =>
  settledEvent(turn, requestId, expireRequest)

export const denialReason = ({ reason }: typeof PermissionRequestPart.Type) =>
  reason ?? "The user denied this tool call."

export const settleWith = (part: RequestPart, answer: HostAnswer) =>
  Effect.suspend(() => {
    const settled = answerRequest(part, answer)

    return settled === undefined
      ? Effect.fail(new HostThreadError({ message: "That answer doesn't fit the request." }))
      : Effect.succeed(settled)
  })

export type RequestInputs = {
  Asked: { readonly part: RequestPart }
  Answered: { readonly requestId: string; readonly answer: HostAnswer }
}

export type RequestInput = Data.TaggedEnum<RequestInputs>

const Input = Data.taggedEnum<RequestInput>()

export const isAsked = Input.$is("Asked")

type Respond = (settled: RequestPart | null) => Effect.Effect<void>

export const waitingRequests = (inbox: Queue.Enqueue<RequestInput>) => {
  const pending = new Map<string, { readonly part: RequestPart; readonly respond: Respond }>()

  const withdraw = (requestId: string) =>
    Effect.suspend(() => {
      const asked = pending.get(requestId)
      pending.delete(requestId)

      return asked === undefined ? Effect.void : asked.respond(null)
    }).pipe(Effect.uninterruptible)

  return {
    get size() {
      return pending.size
    },
    ask: (part: RequestPart, respond: Respond) =>
      Effect.suspend(() => {
        pending.set(part.requestId, { part, respond })

        return Queue.offer(inbox, Input.Asked({ part })).pipe(Effect.asVoid)
      }).pipe(Effect.uninterruptible),
    expire: (part: RequestPart) =>
      Effect.sync(
        () => pending.get(part.requestId)?.part === part && pending.delete(part.requestId),
      ),
    withdraw,
    withdrawAll: Effect.suspend(() => {
      const open = Array.from(pending.values())
      pending.clear()

      return Effect.forEach(open, ({ respond }) => respond(null), { concurrency: 1, discard: true })
    }).pipe(Effect.uninterruptible),
    answerWhile: (isRunning: () => boolean) =>
      Effect.fnUntraced(function* (requestId: string, answer: HostAnswer) {
        const asked = pending.get(requestId)

        if (!isRunning() || asked === undefined) return yield* new RequestNotWaiting()

        const settled = yield* settleWith(asked.part, answer)

        if (!isRunning() || pending.get(requestId) !== asked) return yield* new RequestNotWaiting()

        pending.delete(requestId)
        yield* Queue.offer(inbox, Input.Answered({ requestId, answer }))

        return yield* asked.respond(settled)
      }, Effect.uninterruptible),
  }
}
