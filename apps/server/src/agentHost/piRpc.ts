import {
  Data,
  Deferred,
  Duration,
  Effect,
  Fiber,
  Option,
  Predicate,
  Queue,
  Schema,
  Scope,
  Stream,
} from "effect"
import { ChildProcessSpawner } from "effect/process"
import { stripVTControlCharacters } from "node:util"
import { launchCommand } from "../processes"
import { HostThreadError } from "./protocol"
import { ToolInput } from "./toolCalls"
import { lineFramer } from "./lineFramer"
import { warn } from "../diagnosticLog"

const PI_STALE_LOCK_WAIT = Duration.seconds(30)

const REQUEST_TIMEOUT = Duration.times(PI_STALE_LOCK_WAIT, 2)

const STDERR_DRAIN = Duration.seconds(1)

const MAX_ERROR_CHARS = 500

const ERROR_LINE = /^(?:\w*Error\b.*: |No models available|Stored session working directory).+$/

export const errorIn = (line: string) =>
  stripVTControlCharacters(line).match(ERROR_LINE)?.[0].slice(0, MAX_ERROR_CHARS) ?? null

export class PiStopped extends Data.TaggedError("PiStopped")<{
  readonly lastError: string | null
}> {}

const ToolResult = Schema.Struct({
  content: Schema.Array(
    Schema.Struct({ type: Schema.String, text: Schema.optional(Schema.String) }),
  ),
})

export type ToolResult = typeof ToolResult.Type

export const ToolCall = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  arguments: ToolInput,
})

const AssistantUpdate = Schema.Union([
  Schema.Struct({
    type: Schema.Literals(["text_start", "thinking_start"]),
    contentIndex: Schema.Int,
  }),
  Schema.Struct({
    type: Schema.Literals(["text_delta", "thinking_delta"]),
    contentIndex: Schema.Int,
    delta: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literals(["text_end", "thinking_end"]),
    contentIndex: Schema.Int,
    content: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("toolcall_end"),
    toolCall: ToolCall,
  }),
])

export type AssistantUpdate = typeof AssistantUpdate.Type

const Message = Schema.Struct({
  role: Schema.String,
  stopReason: Schema.optional(Schema.String),
  errorMessage: Schema.optional(Schema.String),
})

const PiEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literals(["agent_start", "agent_settled"]) }),
  Schema.Struct({ type: Schema.Literals(["message_start", "message_end"]), message: Message }),
  Schema.Struct({ type: Schema.Literal("message_update"), assistantMessageEvent: AssistantUpdate }),
  Schema.Struct({
    type: Schema.Literal("tool_execution_start"),
    toolCallId: Schema.String,
    toolName: Schema.String,
    args: ToolInput,
  }),
  Schema.Struct({
    type: Schema.Literal("tool_execution_end"),
    toolCallId: Schema.String,
    result: ToolResult,
    isError: Schema.Boolean,
  }),
  Schema.Struct({
    type: Schema.Literal("extension_ui_request"),
    id: Schema.String,
    method: Schema.String,
    title: Schema.optional(Schema.String),
    message: Schema.optional(Schema.String),
    placeholder: Schema.optional(Schema.String),
    options: Schema.optional(Schema.Array(Schema.String)),
    statusKey: Schema.optional(Schema.String),
    statusText: Schema.optional(Schema.String),
    timeout: Schema.optional(Schema.Number),
  }),
])

export type PiEvent = typeof PiEvent.Type

const Response = Schema.Struct({
  type: Schema.Literal("response"),
  id: Schema.String,
  success: Schema.Boolean,
  data: Schema.optional(Schema.Unknown),
  error: Schema.optional(Schema.Unknown),
})

const decodeRecord = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Union([Response, PiEvent])),
)

interface PiImage {
  readonly type: "image"
  readonly data: string
  readonly mimeType: string
}

export type DialogReply =
  | { readonly cancelled: true }
  | { readonly value: string }
  | { readonly confirmed: boolean }

type PiCommand =
  | { readonly type: "prompt"; readonly message: string; readonly images: ReadonlyArray<PiImage> }
  | { readonly type: "steer"; readonly message: string; readonly images: ReadonlyArray<PiImage> }
  | { readonly type: "clear_queue" }
  | { readonly type: "abort" }
  | { readonly type: "get_state" }
  | { readonly type: "get_available_models" }
  | { readonly type: "get_commands" }
  | { readonly type: "set_model"; readonly provider: string; readonly modelId: string }
  | { readonly type: "set_thinking_level"; readonly level: string }
  | ({ readonly type: "extension_ui_response"; readonly id: string } & DialogReply)

export const PromptAccepted = Schema.Struct({ disposition: Schema.optional(Schema.String) })

export const ClearedQueue = Schema.Struct({
  steering: Schema.Array(Schema.String),
  followUp: Schema.Array(Schema.String),
})

const PiModel = Schema.Struct({
  provider: Schema.String,
  id: Schema.String,
  name: Schema.optional(Schema.String),
  reasoning: Schema.optional(Schema.Boolean),
  thinkingLevelMap: Schema.optional(Schema.Record(Schema.String, Schema.NullOr(Schema.Unknown))),
})

export type PiModel = typeof PiModel.Type

export const SessionState = Schema.Struct({
  model: Schema.optional(Schema.NullOr(PiModel)),
  isStreaming: Schema.Boolean,
  isCompacting: Schema.Boolean,
})

export const AvailableModels = Schema.Struct({ models: Schema.Array(PiModel) })

export const AvailableCommands = Schema.Struct({
  commands: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      description: Schema.optional(Schema.String),
      source: Schema.String,
      sourceInfo: Schema.Struct({ path: Schema.String }),
    }),
  ),
})

export interface PiRpc {
  readonly exited: Effect.Effect<PiStopped>
  readonly send: (command: PiCommand) => Effect.Effect<void>
  readonly request: <A>(
    command: PiCommand,
    schema: Schema.Decoder<A>,
  ) => Effect.Effect<A, string | PiStopped>
}

export const startPiRpc = Effect.fnUntraced(function* (
  piCommand: string,
  folder: string,
  thread?: string,
  flags: ReadonlyArray<string> = [],
  env: Record<string, string> = {},
  deliver: (event: PiEvent) => Effect.Effect<void> = () => Effect.void,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const scope = yield* Scope.Scope

  const child = yield* spawner
    .spawn(
      launchCommand(
        piCommand,
        ["--mode", "rpc", ...(thread === undefined ? [] : ["--session-id", thread]), ...flags],
        {
          cwd: folder,
          env,
          extendEnv: true,
          forceKillAfter: "1 second",
        },
      ),
    )
    .pipe(
      Effect.tapError((cause) => warn("pi could not start", cause)),
      Effect.mapError((error) =>
        Predicate.isTagged(error.reason, "NotFound")
          ? new HostThreadError({
              message: "pi isn't installed. Install it, or set its command in Settings.",
            })
          : new HostThreadError({ message: "pi could not start. Check its installation." }),
      ),
    )

  const outgoing = yield* Queue.unbounded<Uint8Array>()
  const done = yield* Deferred.make<PiStopped>()
  const pending = new Map<string, Deferred.Deferred<unknown, string | PiStopped>>()
  const encoder = new TextEncoder()
  let nextRequest = 0
  let stopped: PiStopped | undefined
  let lastError: string | null = null

  const write = (record: PiCommand & { readonly id?: string }) =>
    Queue.offer(outgoing, encoder.encode(`${JSON.stringify(record)}\n`)).pipe(Effect.asVoid)

  const route = (line: string) =>
    Option.match(decodeRecord(line), {
      onNone: () => Effect.void,
      onSome: (record) => {
        if (record.type !== "response") return deliver(record)

        const waiting = pending.get(record.id)

        if (waiting === undefined) return Effect.void

        return record.success
          ? Deferred.succeed(waiting, record.data)
          : Deferred.fail(
              waiting,
              Predicate.isString(record.error) ? record.error : "pi refused the command",
            )
      },
    })

  yield* Stream.fromQueue(outgoing).pipe(
    Stream.run(child.stdin),
    Effect.ignore,
    Effect.forkIn(scope),
  )

  const stderr = yield* child.stderr.pipe(
    Stream.decodeText(),
    Stream.tap((chunk) => (chunk.trim() === "" ? Effect.void : warn("pi wrote to stderr", chunk))),
    Stream.splitLines,
    Stream.runForEach((line) =>
      Effect.sync(() => {
        lastError = errorIn(line) ?? lastError
      }),
    ),
    Effect.ignore,
    Effect.forkIn(scope),
  )

  yield* Effect.gen(function* () {
    const frame = lineFramer()

    yield* child.stdout.pipe(
      Stream.decodeText(),
      Stream.runForEach((chunk) =>
        Effect.forEach(frame(chunk), route, { concurrency: 1, discard: true }),
      ),
      Effect.ignore,
    )

    yield* Fiber.join(stderr).pipe(Effect.timeoutOption(STDERR_DRAIN))
    stopped = new PiStopped({ lastError })

    for (const waiting of pending.values()) yield* Deferred.fail(waiting, stopped)
    yield* Deferred.succeed(done, stopped)
  }).pipe(Effect.forkIn(scope))

  return {
    exited: Deferred.await(done),
    send: write,
    request: <A>(command: PiCommand, schema: Schema.Decoder<A>) =>
      Effect.gen(function* () {
        if (stopped !== undefined) return yield* stopped
        const id = `glass-${++nextRequest}`
        const response = yield* Deferred.make<unknown, string | PiStopped>()
        pending.set(id, response)
        yield* write({ ...command, id })

        const data = yield* Deferred.await(response).pipe(
          Effect.timeoutOrElse({
            duration: REQUEST_TIMEOUT,
            orElse: () => Effect.fail(`pi didn't answer ${command.type}`),
          }),
          Effect.ensuring(Effect.sync(() => pending.delete(id))),
        )

        return yield* Schema.decodeUnknownEffect(schema)(data).pipe(
          Effect.mapError(() => `pi answered ${command.type} unexpectedly`),
        )
      }),
  } satisfies PiRpc
})
