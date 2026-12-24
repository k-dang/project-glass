import {
  type AgentEvent,
  applyThreadEvent,
  endTurnEvents,
  isWaiting,
  PartAppended,
  PartSet,
  QuestionPart,
  SteerPart,
  TextPart,
  ThinkingPart,
  type Turn,
  TurnDone,
  type TurnEnding,
  TurnFailed,
  type TurnPart,
  type TurnMessage,
  withContextOf,
} from "@glass/contracts"
import { Data, type DateTime, Predicate } from "effect"
import type { AssistantUpdate, ClearedQueue, PiEvent, ToolResult } from "./piRpc"
import { saysSignInFailed } from "../agentFailure"
import { type RequestInputs, answeredEvent, expiredEvent } from "./requests"
import type { Cancelled } from "./turnLoop"
import type { Steer, Steering, StopEnding, TurnMachine } from "./turnPhase"
import { runningToolCall, type ToolInput, toolOutput } from "./toolCalls"

export type Input = Data.TaggedEnum<
  RequestInputs & {
    Event: { readonly event: PiEvent }
    Accepted: { readonly turnId: string; readonly handled: boolean }
    Refused: { readonly turnId: string }
    Idle: { readonly idle: boolean; readonly generation: number }
    Expired: { readonly requestId: string }
    SteerHandled: { readonly steer: Steer }
    Exited: { readonly lastError: string | null }
  }
>

export const Input = Data.taggedEnum<Input>()

export type Command = Data.TaggedEnum<{
  CheckIdle: { readonly generation: number }
  DeclineDialog: { readonly id: string }
  Resume: { readonly turnId: string; readonly steers: ReadonlyArray<Steer> }
}>

export const Command = Data.taggedEnum<Command>()

export interface TurnState extends Steering {
  readonly turn: Turn
  readonly partByBlock: ReadonlyMap<number, number>
  readonly toolCalls: ReadonlyMap<string, number>
  readonly providerError: string | null
  readonly generation: number
  readonly promptTakenIn: boolean
  readonly retriesDelivery: boolean
}

interface Step {
  readonly state: TurnState | null
  readonly events: ReadonlyArray<AgentEvent>
  readonly commands: ReadonlyArray<Command>
}

const dialogMethods = new Set(["select", "confirm", "input", "editor"])

const confirmOptions = ["Yes", "No"]

export type Dialog = Extract<PiEvent, { readonly type: "extension_ui_request" }>

export const isDialog = (event: PiEvent): event is Dialog =>
  event.type === "extension_ui_request" && dialogMethods.has(event.method)

export const dialogQuestion = (dialog: Dialog) =>
  QuestionPart.make({
    requestId: dialog.id,
    questions: [
      {
        header: null,
        question: dialog.title ?? "",
        detail: dialog.message ?? null,
        options: (dialog.method === "confirm" ? confirmOptions : (dialog.options ?? [])).map(
          (label) => ({ label, description: null }),
        ),
        multiSelect: false,
        freeText: dialog.method === "input" || dialog.method === "editor",
      },
    ],
    status: "waiting",
    answers: null,
  })

export const stoppedReason = (lastError: string | null) =>
  lastError === null
    ? "pi stopped unexpectedly. Check its installation, then send your message again."
    : `pi stopped unexpectedly. The last error it reported: ${lastError}`

const refusedReason = "pi didn't accept the message. Send it again."

export const beginTurn = (
  turnId: string,
  sent: TurnMessage,
  at: DateTime.Utc,
  retriesDelivery = false,
): TurnState => ({
  turn: { id: turnId, ...sent, feedback: [], sentAt: at, ended: null, parts: [] },
  partByBlock: new Map(),
  toolCalls: new Map(),
  providerError: null,
  generation: 0,
  steers: [],
  promptTakenIn: false,
  retriesDelivery,
})

const outputText = (result: ToolResult) =>
  toolOutput(
    result.content.flatMap((block) => (block.text === undefined ? [] : [block.text])).join("\n"),
  )

const failureReason = (providerError: string) =>
  saysSignInFailed(providerError)
    ? "pi couldn't sign in to its model provider. Run pi in a terminal to sign in, then send your message again."
    : `pi's model provider returned an error: ${providerError}`

const emptyBlock = (type: string): TurnPart =>
  type.startsWith("text") ? TextPart.make({ text: "" }) : ThinkingPart.make({ text: "" })

export const step = (
  current: TurnState | null,
  input: Input,
  now: DateTime.Utc,
  stopping: StopEnding | null,
): Step => {
  let state = current
  const events: Array<AgentEvent> = []
  const commands: Array<Command> = []

  const emit = (event: AgentEvent) => {
    events.push(event)

    if (state !== null)
      state = { ...state, turn: applyThreadEvent([state.turn], event)[0] ?? state.turn }
  }

  const setPart = (turn: TurnState, index: number, part: TurnPart) =>
    emit(PartSet.make({ turnId: turn.turn.id, index, part }))

  const blockPart = (turn: TurnState, block: number, type: string) => {
    const known = turn.partByBlock.get(block)

    if (known !== undefined) return known
    const index = turn.turn.parts.length
    state = { ...turn, partByBlock: new Map(turn.partByBlock).set(block, index) }
    setPart(state, index, emptyBlock(type))

    return index
  }

  const startToolCall = (turn: TurnState, toolCallId: string, name: string, args: ToolInput) => {
    if (turn.toolCalls.has(toolCallId)) return
    const index = turn.turn.parts.length
    state = { ...turn, toolCalls: new Map(turn.toolCalls).set(toolCallId, index) }

    setPart(state, index, runningToolCall(toolCallId, name, args, null))
  }

  const end = (turn: TurnState, ending: TurnEnding) => {
    const held = turn.steers.map((steer) => SteerPart.make(withContextOf(steer)))
    held.forEach((part, offset) => setPart(turn, turn.turn.parts.length + offset, part))

    for (const event of endTurnEvents(turn.turn.id, [...turn.turn.parts, ...held], {
      at: now,
      ending,
    }))
      emit(event)
    state = null
  }

  const finish = (turn: TurnState, ending: TurnEnding) => end(turn, stopping ?? ending)

  const recoversOnNextHost = (turn: TurnState) => turn.retriesDelivery && stopping === null

  const loseDelivery = (turn: TurnState, ending: TurnEnding) => {
    if (recoversOnNextHost(turn)) state = null
    else end(turn, ending)
  }

  const showSteer = (turn: TurnState, steer: Steer) => {
    state = { ...turn, steers: turn.steers.filter((sent) => sent !== steer) }
    setPart(state, turn.turn.parts.length, SteerPart.make(withContextOf(steer)))
  }

  const takeIn = (turn: TurnState) => {
    const [steer] = turn.steers

    if (!turn.promptTakenIn) state = { ...turn, promptTakenIn: true }
    else if (steer !== undefined) showSteer(turn, steer)
  }

  const update = (turn: TurnState, change: AssistantUpdate) => {
    if (change.type === "toolcall_end") {
      startToolCall(turn, change.toolCall.id, change.toolCall.name, change.toolCall.arguments)

      return
    }

    const index = blockPart(turn, change.contentIndex, change.type)
    const part = state?.turn.parts[index]

    if (!Predicate.isTagged(part, "Text") && !Predicate.isTagged(part, "Thinking")) return

    if ("delta" in change && change.delta !== "")
      emit(PartAppended.make({ turnId: turn.turn.id, index, text: change.delta }))

    if ("content" in change && part.text !== change.content)
      setPart(turn, index, { ...part, text: change.content })
  }

  const onEvent = (turn: TurnState, event: PiEvent) => {
    switch (event.type) {
      case "agent_start":
        state = { ...turn, generation: turn.generation + 1 }
        break
      case "agent_settled":
        commands.push(Command.CheckIdle({ generation: turn.generation }))
        break
      case "message_start":
        if (event.message.role === "assistant") state = { ...turn, partByBlock: new Map() }

        if (event.message.role === "user") takeIn(turn)
        break
      case "message_end":
        if (event.message.role === "assistant")
          state = {
            ...turn,
            providerError:
              event.message.stopReason === "error"
                ? event.message.errorMessage?.trim() || "unknown error"
                : null,
          }
        break
      case "message_update":
        update(turn, event.assistantMessageEvent)
        break
      case "tool_execution_start":
        startToolCall(turn, event.toolCallId, event.toolName, event.args)
        break
      case "tool_execution_end": {
        const index = turn.toolCalls.get(event.toolCallId)
        const part = index === undefined ? undefined : turn.turn.parts[index]

        if (index !== undefined && Predicate.isTagged(part, "ToolCall"))
          setPart(turn, index, {
            ...part,
            output: outputText(event.result),
            status: event.isError ? "failed" : "done",
          })
        break
      }

      case "extension_ui_request":
        if (event.method === "notify" && event.message !== undefined)
          setPart(turn, turn.turn.parts.length, TextPart.make({ text: event.message }))
    }
  }

  Input.$match(input, {
    Event: ({ event }) => {
      if (state !== null) onEvent(state, event)
    },
    Asked: ({ part }) => {
      if (state === null || stopping !== null)
        commands.push(Command.DeclineDialog({ id: part.requestId }))
      else setPart(state, state.turn.parts.length, part)
    },
    Answered: ({ requestId, answer }) => {
      const settled = state === null ? undefined : answeredEvent(state.turn, requestId, answer)

      if (settled !== undefined) emit(settled)
    },
    Expired: ({ requestId }) => {
      const settled = state === null ? undefined : expiredEvent(state.turn, requestId)

      if (settled !== undefined) emit(settled)
    },
    Accepted: ({ turnId, handled }) => {
      if (handled && state?.turn.id === turnId) finish(state, TurnDone.make({}))
    },
    Refused: ({ turnId }) => {
      if (state?.turn.id === turnId)
        loseDelivery(state, stopping ?? TurnFailed.make({ reason: refusedReason }))
    },
    Idle: ({ idle, generation }) => {
      if (state === null || !idle || generation !== state.generation) return

      if (state.steers.length > 0 && stopping === null) {
        commands.push(Command.Resume({ turnId: state.turn.id, steers: state.steers }))

        return
      }

      finish(
        state,
        state.providerError === null
          ? TurnDone.make({})
          : TurnFailed.make({ reason: failureReason(state.providerError) }),
      )
    },
    SteerHandled: ({ steer }) => {
      if (state !== null) showSteer(state, steer)
    },
    Exited: ({ lastError }) => {
      if (state !== null)
        loseDelivery(state, stopping ?? TurnFailed.make({ reason: stoppedReason(lastError) }))
    },
  })

  if (current !== null && state === null) {
    for (const part of current.turn.parts)
      if (isWaiting(part)) commands.push(Command.DeclineDialog({ id: part.requestId }))
  }

  return { state, events, commands }
}

export const clearedSteers = (
  held: ReadonlyArray<Steer>,
  cleared: typeof ClearedQueue.Type,
): Cancelled => {
  const ours = held.slice(Math.max(0, held.length - cleared.steering.length))

  const others = [
    ...cleared.steering.slice(0, cleared.steering.length - ours.length),
    ...cleared.followUp,
  ]

  return {
    steers: ours.map(({ id }) => id),
    others: others.map((message) => ({ message, images: [], context: null })),
  }
}

export const machine: TurnMachine<TurnState, Input, Command> = {
  step,
  begin: beginTurn,
  startsRun: (input) => Input.$is("Event")(input) && input.event.type === "agent_start",
  exitInput: Input.Exited({ lastError: null }),
  stoppedReason: stoppedReason(null),
}
