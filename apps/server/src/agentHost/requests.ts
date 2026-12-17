import {
  type AgentEvent,
  answerRequest,
  expireRequest,
  isRequestPart,
  isWaiting,
  PartSet,
  type PermissionRequestPart,
  type HostAnswer,
  type RequestPart,
  type Turn,
} from "@glass/contracts"
import { Effect } from "effect"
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
