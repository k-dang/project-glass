import {
  type AgentEvent,
  applyThreadEvent,
  endTurnEvents,
  PartAppended,
  PartSet,
  SteerPart,
  TextPart,
  ThinkingPart,
  type Turn,
  TurnDone,
  type TurnEnding,
  TurnFailed,
  type TurnMessage,
  type TurnPart,
  TurnStopped,
  withContextOf,
} from "@glass/contracts"
import { Data, type DateTime, Option, Predicate, Schema } from "effect"
import { randomUUID } from "node:crypto"
import { saysSignInFailed } from "../../agentFailure"
import { type RequestInputs, answeredEvent } from "../requests"
import { asyncQuestion } from "./codexRequests"
import { runningToolCall, ToolInput, toolOutput } from "../toolCalls"
import type { Steer, Steering, StopEnding, TurnMachine } from "../turnPhase"
import type { Notification, ThreadItem } from "./protocol"

export type Input = Data.TaggedEnum<
  RequestInputs & {
    Notified: { readonly notification: Notification }
    Refused: { readonly turnId: string; readonly reason: string }
    Exited: {}
  }
>

export const Input = Data.taggedEnum<Input>()

export interface TurnState extends Steering {
  readonly turn: Turn
  readonly codexTurnId: string | null
  readonly items: ReadonlyMap<string, number>
  readonly failure: string | null
}

interface Step {
  readonly state: TurnState | null
  readonly events: ReadonlyArray<AgentEvent>
}

export const stoppedReason =
  "Codex stopped unexpectedly. Check its installation, then send your message again."

export const beginTurn = (turnId: string, sent: TurnMessage, at: DateTime.Utc): TurnState => ({
  turn: { id: turnId, ...sent, feedback: [], sentAt: at, ended: null, parts: [] },
  codexTurnId: null,
  items: new Map(),
  steers: [],
  failure: null,
})

const failedEnding = (said: string): TurnEnding => {
  const words = said.trim()

  if (saysSignInFailed(words))
    return TurnFailed.make({
      reason:
        "Codex couldn't sign in. Run codex login in a terminal, then send your message again.",
    })

  return TurnFailed.make({
    reason:
      words === ""
        ? "Codex stopped with an error. Send your message again to retry."
        : `Codex stopped with an error: ${words}`,
  })
}

const decodeToolInput = Schema.decodeUnknownOption(ToolInput)

const inputOf = (value: Schema.Json) => Option.getOrElse(decodeToolInput(value), () => ({}))

const McpResult = Schema.Struct({
  content: Schema.Array(
    Schema.Struct({ type: Schema.String, text: Schema.optional(Schema.String) }),
  ),
})

const decodeMcpResult = Schema.decodeUnknownOption(McpResult)

const textsOf = (parts: ReadonlyArray<{ readonly text?: string | undefined }>) =>
  parts.flatMap(({ text }) => (text === undefined ? [] : [text])).join("\n")

const mcpOutput = (result: Schema.Json | null) =>
  Option.match(decodeMcpResult(result), {
    onNone: () => "",
    onSome: ({ content }) => textsOf(content),
  })

const toolCallOf = (item: ThreadItem) => {
  switch (item.type) {
    case "commandExecution":
      return { name: "shell", input: { command: item.command, cwd: item.cwd } }
    case "fileChange":
      return {
        name: "apply_patch",
        input: {
          path: item.changes.map(({ path }) => path).join(", "),
          added: item.changes.flatMap(({ path, kind }) => (kind.type === "add" ? [path] : [])),
        },
      }
    case "mcpToolCall":
      return { name: `mcp__${item.server}__${item.tool}`, input: inputOf(item.arguments) }
    case "dynamicToolCall":
      return { name: item.tool, input: inputOf(item.arguments) }
    case "webSearch":
      return { name: "web_search", input: { query: item.query } }
    default:
      return null
  }
}

const finishedToolCall = (item: ThreadItem) => {
  switch (item.type) {
    case "commandExecution":
      return { output: item.aggregatedOutput ?? "", done: item.status === "completed" }
    case "fileChange":
      return {
        output: item.changes.map(({ diff }) => diff).join("\n"),
        done: item.status === "completed",
      }
    case "mcpToolCall":
      return {
        output: item.error?.message ?? mcpOutput(item.result),
        done: item.status === "completed",
      }
    case "dynamicToolCall":
      return { output: textsOf(item.contentItems ?? []), done: item.status === "completed" }
    case "webSearch":
      return { output: "", done: true }
    default:
      return null
  }
}

const reasoningText = (summary: ReadonlyArray<string>, content: ReadonlyArray<string>) =>
  (summary.length > 0 ? summary : content).join("\n\n")

export const step = (
  current: TurnState | null,
  input: Input,
  now: DateTime.Utc,
  stopping: StopEnding | null,
): Step => {
  if (current === null) return { state: null, events: [] }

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

  const setPart = (index: number, part: TurnPart) =>
    emit(PartSet.make({ turnId: state.turn.id, index, part }))

  const itemPart = (itemId: string, part: () => TurnPart) => {
    const known = state.items.get(itemId)

    if (known !== undefined) return known

    const index = addPart(part())
    state = { ...state, items: new Map(state.items).set(itemId, index) }

    return index
  }

  const showSteers = (taken: ReadonlyArray<Steer>) => {
    for (const steer of taken) addPart(SteerPart.make(withContextOf(steer)))

    state = { ...state, steers: state.steers.filter((steer) => !taken.includes(steer)) }
  }

  const end = (ending: TurnEnding) => {
    const steersNotTakenIn = stopping === null ? [] : state.steers.map(withContextOf)

    if (stopping === null) showSteers(state.steers)

    for (const event of endTurnEvents(state.turn.id, state.turn.parts, { at: now, ending })) {
      const reported =
        Predicate.isTagged(event, "TurnEnded") && steersNotTakenIn.length > 0
          ? { ...event, steersNotTakenIn }
          : event

      emit(reported)
    }

    ended = true
  }

  const appendTo = (index: number, text: string) => {
    if (text !== "") emit(PartAppended.make({ turnId: state.turn.id, index, text }))
  }

  const settleText = (index: number, text: string) => {
    const part = state.turn.parts[index]

    if (
      (Predicate.isTagged(part, "Text") || Predicate.isTagged(part, "Thinking")) &&
      part.text !== text
    )
      setPart(index, { ...part, text })
  }

  const started = (item: ThreadItem) => {
    if (item.type === "userMessage") {
      showSteers(state.steers.filter(({ id }) => id === item.clientId))

      return
    }

    if (item.type === "agentMessage") {
      if (item.delivery === "async") return

      itemPart(item.id, () => TextPart.make({ text: "" }))

      return
    }

    const call = toolCallOf(item)

    if (call !== null)
      itemPart(item.id, () => runningToolCall(item.id, call.name, call.input, null))
  }

  const completed = (item: ThreadItem) => {
    if (item.type === "agentMessage") {
      if (item.delivery === "async" && item.questions?.length) {
        const question = asyncQuestion(randomUUID(), item.questions)
        const shown = state.items.get(item.id)

        if (shown === undefined) itemPart(item.id, () => question)
        else setPart(shown, question)

        return
      }

      settleText(
        itemPart(item.id, () => TextPart.make({ text: "" })),
        item.text,
      )

      return
    }

    if (item.type === "reasoning") {
      const text = reasoningText(item.summary, item.content)

      if (text !== "")
        settleText(
          itemPart(item.id, () => ThinkingPart.make({ text: "" })),
          text,
        )

      return
    }

    started(item)
    const finished = finishedToolCall(item)
    const index = state.items.get(item.id)
    const part = index === undefined ? undefined : state.turn.parts[index]

    if (finished !== null && index !== undefined && Predicate.isTagged(part, "ToolCall"))
      setPart(index, {
        ...part,
        output: toolOutput(finished.output),
        status: finished.done ? "done" : "failed",
      })
  }

  const onNotification = (notification: Notification) => {
    switch (notification.method) {
      case "turn/started":
        state = { ...state, codexTurnId: notification.params.turn.id }
        break
      case "turn/completed": {
        const { turn } = notification.params

        if (state.codexTurnId !== null && turn.id !== state.codexTurnId) break

        if (stopping !== null) end(stopping)
        else if (turn.status === "failed")
          end(failedEnding(turn.error?.message ?? state.failure ?? ""))
        else if (turn.status === "interrupted") end(TurnStopped.make({}))
        else end(TurnDone.make({}))
        break
      }

      case "item/started":
        started(notification.params.item)
        break
      case "item/completed":
        completed(notification.params.item)
        break
      case "item/agentMessage/delta":
        appendTo(
          itemPart(notification.params.itemId, () => TextPart.make({ text: "" })),
          notification.params.delta,
        )
        break
      case "item/reasoning/textDelta":
      case "item/reasoning/summaryTextDelta":
        appendTo(
          itemPart(notification.params.itemId, () => ThinkingPart.make({ text: "" })),
          notification.params.delta,
        )
        break
      case "error":
        if (!notification.params.willRetry)
          state = { ...state, failure: notification.params.error.message }
    }
  }

  Input.$match(input, {
    Notified: ({ notification }) => onNotification(notification),
    Refused: ({ turnId, reason }) => {
      if (turnId === state.turn.id) end(stopping ?? TurnFailed.make({ reason }))
    },
    Asked: ({ part }) => {
      addPart(part)
    },
    Answered: ({ requestId, answer }) => {
      const settled = answeredEvent(state.turn, requestId, answer)

      if (settled !== undefined) emit(settled)
    },
    Exited: () => end(stopping ?? TurnFailed.make({ reason: stoppedReason })),
  })

  return { state: ended ? null : state, events }
}

export const machine: TurnMachine<TurnState, Input, never> = {
  step,
  begin: beginTurn,
  startsRun: (input) =>
    Input.$is("Notified")(input) && input.notification.method === "turn/started",
  exitInput: Input.Exited(),
  stoppedReason,
}
