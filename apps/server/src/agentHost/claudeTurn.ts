import type { SDKMessage, SDKResultMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk"
import {
  type AgentEvent,
  applyThreadEvent,
  BackgroundReplyPart,
  type BackgroundWork,
  endTurnEvents,
  PartAppended,
  PartSet,
  SteerPart,
  TextPart,
  ThinkingPart,
  ToolCallStatusSet,
  type Turn,
  TurnDone,
  type TurnEnding,
  TurnFailed,
  type TurnPart,
  type TurnMessage,
  withContextOf,
} from "@glass/contracts"
import { Data, type DateTime, Option, Predicate, Schema } from "effect"
import { saysSignInFailed } from "../agentFailure"
import { type RequestInputs, answeredEvent, expiredEvent } from "./requests"
import type { Steer, Steering, StopEnding, TurnMachine } from "./turnPhase"
import { runningToolCall, ToolInput, toolOutput } from "./toolCalls"

export type Input = Data.TaggedEnum<
  RequestInputs & {
    Message: { readonly message: SDKMessage }
    MessageSent: { readonly uuid: string }
    WakeEnded: { readonly result: SDKResultMessage }
    Expired: { readonly requestId: string }
    BackgroundWorkEnded: {
      readonly work: BackgroundWork
      readonly toolCallId: string | null
      readonly wakesMainAgent: boolean
    }
    Exited: {}
  }
>

export const Input = Data.taggedEnum<Input>()

const CLAUDE_RESULT_ID_LIMIT = 64

export interface TurnState extends Steering {
  readonly turn: Turn
  readonly firstEntry: string | null
  readonly partByBlock: ReadonlyMap<number, number>
  readonly toolCalls: ReadonlyMap<string, number>
  readonly earlierRunFailure: TurnEnding | null
  readonly message: "waiting" | "taken in" | { readonly uuid: string }
  readonly backgroundReplyFrom: number | null
  readonly wokenBy: ReadonlyArray<BackgroundWork>
  readonly endedDuringWake: ReadonlyArray<BackgroundWork>
  readonly wakeEnding: TurnEnding | null
}

interface Step {
  readonly state: TurnState | null
  readonly events: ReadonlyArray<AgentEvent>
}

export const stoppedReason =
  "Claude Code stopped unexpectedly. Check its installation, then send your message again."

export const beginTurn = (
  turnId: string,
  sent: TurnMessage,
  at: DateTime.Utc,
  endedWhileIdle: ReadonlyArray<BackgroundWork>,
  onItsOwn: boolean,
): TurnState => ({
  turn: { id: turnId, ...sent, feedback: [], sentAt: at, ended: null, parts: [] },
  firstEntry: null,
  partByBlock: new Map(),
  toolCalls: new Map(),
  steers: [],
  earlierRunFailure: null,
  message: onItsOwn ? "taken in" : "waiting",
  backgroundReplyFrom: onItsOwn ? null : 0,
  wokenBy: endedWhileIdle,
  endedDuringWake: [],
  wakeEnding: null,
})

export const isFailure = (message: SDKMessage): message is SDKResultMessage =>
  message.type === "result" && (message.subtype !== "success" || message.is_error)

export const isWakeResult = (message: SDKMessage): message is SDKResultMessage =>
  message.type === "result" && message.origin?.kind === "task-notification"

const isTaskReportWithoutModelTurn = (result: SDKResultMessage) =>
  isWakeResult(result) && result.num_turns === 0 && !isStamped(result) && !isFailure(result)

const endingOf = (result: SDKResultMessage): TurnEnding => {
  if (!isFailure(result)) return TurnDone.make({})

  const [said, status] =
    result.subtype === "success"
      ? [result.result, result.api_error_status]
      : [result.errors.join("\n"), null]

  if (status === 401 || status === 403 || saysSignInFailed(said))
    return TurnFailed.make({
      reason:
        "Claude Code couldn't sign in. Run claude in a terminal to sign in, then send your message again.",
    })

  const words = said.trim()

  return TurnFailed.make({
    reason:
      words === ""
        ? "Claude Code stopped with an error. Send your message again to retry."
        : `Claude Code stopped with an error: ${words}`,
  })
}

const isMainThreadReply = (message: SDKMessage) =>
  (message.type === "stream_event" || message.type === "assistant") &&
  message.parent_tool_use_id === null

const decodeToolInput = Schema.decodeUnknownOption(ToolInput)

const Answered = Schema.Struct({
  user_message_uuid: Schema.optional(Schema.String),
  user_message_uuids: Schema.optional(Schema.Array(Schema.String)),
})

const decodeAnswered = Schema.decodeUnknownOption(Answered)

const isLocalCommandReply = Schema.is(Schema.Struct({ local_command_source: Schema.Unknown }))

const answered = (message: SDKMessage): ReadonlyArray<string> =>
  Option.match(decodeAnswered(message), {
    onNone: () => [],
    onSome: ({ user_message_uuid, user_message_uuids }) =>
      user_message_uuids ?? (user_message_uuid === undefined ? [] : [user_message_uuid]),
  })

export const isStamped = (message: SDKMessage) => answered(message).length > 0

const holdsMainThreadReply = (parts: ReadonlyArray<TurnPart>) =>
  parts.some(
    (part) =>
      Predicate.isTagged(part, "Text") ||
      Predicate.isTagged(part, "Thinking") ||
      (Predicate.isTagged(part, "ToolCall") && part.parentToolCallId === null),
  )

const beginsReply = (message: SDKMessage) =>
  message.type === "system" || message.type === "stream_event"

type ToolResult = Extract<
  Exclude<SDKUserMessage["message"]["content"], string>[number],
  { readonly type: "tool_result" }
>

const resultText = (content: ToolResult["content"]) =>
  toolOutput(
    Schema.is(Schema.String)(content)
      ? content
      : (content ?? []).flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n"),
  )

const streamedText = (delta: {
  readonly type: string
  readonly text?: string
  readonly thinking?: string
}) => {
  switch (delta.type) {
    case "text_delta":
      return delta.text ?? ""
    case "thinking_delta":
      return delta.thinking ?? ""
    default:
      return ""
  }
}

const endedToolCall = (input: Input) =>
  Input.$is("BackgroundWorkEnded")(input) &&
  input.toolCallId !== null &&
  input.work.outcome !== "completed"
    ? [ToolCallStatusSet.make({ toolCallId: input.toolCallId, status: input.work.outcome })]
    : []

export const step = (
  current: TurnState | null,
  input: Input,
  now: DateTime.Utc,
  stopping: StopEnding | null,
): Step => {
  if (current === null) return { state: null, events: endedToolCall(input) }

  let state: TurnState = current
  let ended = false
  const events: Array<AgentEvent> = []

  const emit = (event: AgentEvent) => {
    events.push(event)
    state = { ...state, turn: applyThreadEvent([state.turn], event)[0] ?? state.turn }
  }

  const addPart = (part: TurnPart) => {
    const index = state.turn.parts.length
    emit(PartSet.make({ turnId: state.turn.id, index, part }))

    return index
  }

  const end = (ending: TurnEnding) => {
    for (const event of endTurnEvents(state.turn.id, state.turn.parts, { at: now, ending }))
      emit(event)
    ended = true
  }

  const onStreamEvent = (event: Extract<SDKMessage, { type: "stream_event" }>["event"]) => {
    switch (event.type) {
      case "message_start":
        state = { ...state, partByBlock: new Map() }
        break
      case "content_block_start": {
        const block = event.content_block

        if (block.type !== "text" && block.type !== "thinking") break

        const index = addPart(
          block.type === "text" ? TextPart.make({ text: "" }) : ThinkingPart.make({ text: "" }),
        )

        state = { ...state, partByBlock: new Map(state.partByBlock).set(event.index, index) }
        break
      }

      case "content_block_delta": {
        const index = state.partByBlock.get(event.index)
        const text = streamedText(event.delta)

        if (index !== undefined && text !== "")
          emit(PartAppended.make({ turnId: state.turn.id, index, text }))

        break
      }

      default:
        break
    }
  }

  const takeIn = (message: SDKMessage) => {
    if (
      state.message === "taken in" &&
      state.backgroundReplyFrom === null &&
      state.steers.length === 0
    )
      return

    const stamped = answered(message)

    if (stamped.length === 0) return

    if (beginsReply(message)) endBackgroundReply(null)

    const { message: own } = state

    state = {
      ...state,
      message:
        own !== "taken in" && own !== "waiting" && stamped.includes(own.uuid) ? "taken in" : own,
      backgroundReplyFrom: null,
      wakeEnding: null,
    }

    showSteers(state.steers.filter(({ id }) => stamped.includes(id)))
  }

  const endBackgroundReply = (failure: string | null) => {
    const { backgroundReplyFrom: from, wokenBy: work, endedDuringWake } = state

    if (from === null) return

    const reply = state.turn.parts.slice(from)

    if (failure === null && !holdsMainThreadReply(reply)) return

    addPart(BackgroundReplyPart.make({ partCount: reply.length, work, failure }))
    state = { ...state, wokenBy: endedDuringWake, endedDuringWake: [] }
  }

  const waitForNextRun = () => {
    state = { ...state, backgroundReplyFrom: state.turn.parts.length }
  }

  const showSteers = (taken: ReadonlyArray<Steer>) => {
    for (const steer of taken) addPart(SteerPart.make(withContextOf(steer)))

    state = { ...state, steers: state.steers.filter((steer) => !taken.includes(steer)) }
  }

  const onIdle = () => {
    const ending = stopping ?? (state.wakeEnding && (state.earlierRunFailure ?? state.wakeEnding))

    if (ending === null) return

    showSteers(state.steers)
    end(ending)
  }

  const onWakeResult = (result: SDKResultMessage) => {
    if (
      stopping !== null ||
      isTaskReportWithoutModelTurn(result) ||
      (state.message === "taken in" && state.steers.length === 0)
    )
      return onResult(result)

    const ending = endingOf(result)
    const failed = Predicate.isTagged(ending, "Failed") ? ending : null

    if (state.backgroundReplyFrom === null)
      state = { ...state, earlierRunFailure: state.earlierRunFailure ?? failed }

    endBackgroundReply(failed?.reason ?? null)
    state = { ...state, wakeEnding: ending }

    return waitForNextRun()
  }

  const onResult = (result: SDKResultMessage) => {
    if (stopping !== null) {
      showSteers(state.steers)

      return end(stopping)
    }

    if (isTaskReportWithoutModelTurn(result)) return undefined

    const ending = endingOf(result)
    const earlierRunFailure = state.earlierRunFailure ?? (isFailure(result) ? ending : null)

    const consumed = result.user_message_uuids

    const lateSteerStartsNextRun =
      state.steers.length > 0 &&
      consumed !== undefined &&
      consumed.length > 0 &&
      consumed.length < CLAUDE_RESULT_ID_LIMIT

    if (lateSteerStartsNextRun) {
      state = { ...state, earlierRunFailure }

      return waitForNextRun()
    }

    showSteers(state.steers)

    return end(earlierRunFailure ?? ending)
  }

  const onMessage = (message: SDKMessage) => {
    takeIn(message)

    switch (message.type) {
      case "stream_event":
        if (message.parent_tool_use_id === null) onStreamEvent(message.event)
        break
      case "assistant":
        if (message.parent_tool_use_id === null)
          state = { ...state, firstEntry: state.firstEntry ?? message.uuid }

        for (const block of message.message.content) {
          if (block.type === "text" && isLocalCommandReply(message)) {
            addPart(TextPart.make({ text: block.text }))
            continue
          }

          if (block.type !== "tool_use" || state.toolCalls.has(block.id)) continue

          const index = addPart(
            runningToolCall(
              block.id,
              block.name,
              Option.getOrElse(decodeToolInput(block.input), () => ({})),
              message.parent_tool_use_id,
            ),
          )

          state = { ...state, toolCalls: new Map(state.toolCalls).set(block.id, index) }
        }

        break
      case "user": {
        const { content } = message.message

        if (Schema.is(Schema.String)(content)) break

        for (const block of content) {
          if (block.type !== "tool_result") continue
          const index = state.toolCalls.get(block.tool_use_id)
          const part = index === undefined ? undefined : state.turn.parts[index]

          if (index !== undefined && part?._tag === "ToolCall")
            emit(
              PartSet.make({
                turnId: state.turn.id,
                index,
                part: {
                  ...part,
                  output: resultText(block.content),
                  status: block.is_error === true ? "failed" : "done",
                },
              }),
            )
        }

        break
      }

      case "result":
        onResult(message)
        break
      case "system":
        if (message.subtype === "session_state_changed" && message.state === "idle") onIdle()
        break
      default:
        break
    }
  }

  Input.$match(input, {
    Message: ({ message }) => onMessage(message),
    Asked: ({ part }) => {
      addPart(part)
    },
    Answered: ({ requestId, answer }) => {
      const settled = answeredEvent(state.turn, requestId, answer)

      if (settled !== undefined) emit(settled)
    },
    Expired: ({ requestId }) => {
      const settled = expiredEvent(state.turn, requestId)

      if (settled !== undefined) emit(settled)
    },
    MessageSent: ({ uuid }) => {
      state = {
        ...state,
        firstEntry: uuid,
        message: state.message === "waiting" ? { uuid } : state.message,
      }
    },
    WakeEnded: ({ result }) => {
      takeIn(result)
      onWakeResult(result)
    },
    BackgroundWorkEnded: ({ work, wakesMainAgent }) => {
      endedToolCall(input).forEach(emit)

      if (!wakesMainAgent || state.message === "taken in") return

      state =
        state.wokenBy.length === 0
          ? { ...state, wokenBy: [work] }
          : { ...state, endedDuringWake: [...state.endedDuringWake, work] }
    },
    Exited: () => {
      showSteers(state.steers)
      end(TurnFailed.make({ reason: stoppedReason }))
    },
  })

  return { state: ended ? null : state, events }
}

export const machine: TurnMachine<TurnState, Input, never> = {
  step,
  begin: beginTurn,
  startsRun: (input) => Input.$is("Message")(input) && isMainThreadReply(input.message),
  endsBackgroundWork: (input) =>
    Input.$is("BackgroundWorkEnded")(input) && input.wakesMainAgent ? input.work : null,
  exitInput: Input.Exited(),
  stoppedReason,
}
