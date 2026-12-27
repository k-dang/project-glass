import {
  Deferred,
  Effect,
  Exit,
  Fiber,
  Option,
  Predicate,
  Queue,
  Schema,
  Scope,
  Stream,
} from "effect"
import { ChildProcessSpawner } from "effect/process"
import { launchCommand } from "../../processes"
import type { ToolReply } from "../hostTool"
import { lineFramer } from "../lineFramer"
import {
  Notification,
  requestResults,
  ServerRequest,
  type RequestMethod,
  type RequestParams,
  type RequestResult,
  type ServerRequestMethod,
  type ServerRequestParams,
  type ServerRequestResults,
} from "./protocol"
import { warn } from "../../diagnosticLog"

export class CodexNotInstalled extends Schema.TaggedError<CodexNotInstalled>()(
  "CodexNotInstalled",
  { message: Schema.String },
) {}

export class CodexStopped extends Schema.TaggedError<CodexStopped>()("CodexStopped", {
  message: Schema.String,
}) {}

export class CodexRequestFailed extends Schema.TaggedError<CodexRequestFailed>()(
  "CodexRequestFailed",
  { method: Schema.String, code: Schema.optional(Schema.Int), message: Schema.String },
) {}

export type ServerRequestHandlers = {
  readonly [M in ServerRequestMethod]: (
    params: ServerRequestParams<M>,
  ) => Effect.Effect<ServerRequestResults[M]>
}

const toolAnswer = ({ accepted, text }: ToolReply): ServerRequestResults["item/tool/call"] => ({
  contentItems: [{ type: "inputText", text }],
  success: accepted,
})

export interface ServedTool {
  readonly name: string
  readonly description: string
  readonly parameters: object
  readonly reply: (given: Schema.Json) => Effect.Effect<ToolReply>
}

export const answerToolCalls =
  (tools: ReadonlyArray<ServedTool>): ServerRequestHandlers["item/tool/call"] =>
  ({ tool, arguments: given }) =>
    (
      tools.find(({ name }) => name === tool)?.reply(given) ??
      Effect.succeed({ accepted: false, text: `There is no tool ${tool}.` })
    ).pipe(Effect.map(toolAnswer))

export const refuseAll: ServerRequestHandlers = {
  "item/commandExecution/requestApproval": () => Effect.succeed({ decision: "cancel" }),
  "item/fileChange/requestApproval": () => Effect.succeed({ decision: "cancel" }),
  "item/permissions/requestApproval": () => Effect.succeed({ permissions: {}, scope: "turn" }),
  "item/tool/requestUserInput": () => Effect.succeed({ answers: {} }),
  "item/tool/call": answerToolCalls([]),
}

export interface CodexAppServerOptions {
  readonly command: string
  readonly answer: ServerRequestHandlers
  readonly deliver: (notification: Notification) => Effect.Effect<void>
}

export interface CodexAppServer {
  readonly request: <M extends RequestMethod>(
    method: M,
    params: RequestParams[M],
  ) => Effect.Effect<RequestResult<M>, CodexRequestFailed | CodexStopped>
  readonly notify: (method: "initialized") => Effect.Effect<void, CodexStopped>
  readonly terminated: Effect.Effect<never, CodexStopped>
}

const RequestId = Schema.Union([Schema.Int, Schema.String])

const RpcError = Schema.Struct({ code: Schema.Int, message: Schema.String })

const decodeIncoming = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Union([
      Schema.Struct({
        id: RequestId,
        method: Schema.String,
        params: Schema.optional(Schema.Json),
      }),
      Schema.Struct({ id: RequestId, result: Schema.Json }),
      Schema.Struct({ id: RequestId, error: RpcError }),
      Schema.Struct({ method: Schema.String, params: Schema.optional(Schema.Json) }),
    ]),
  ),
)

const decodeNotification = Schema.decodeUnknownExit(Notification)

const decodeServerRequest = Schema.decodeUnknownExit(ServerRequest)

const notificationMethods = new Set<string>(
  Notification.members.map((member) => member.fields.method.literal),
)

const serverRequestMethods = new Set<string>(
  ServerRequest.members.map((member) => member.fields.method.literal),
)

const STDERR_TAIL = 4000

type ServerRequestResult = ServerRequestResults[ServerRequestMethod]

type Outgoing =
  | {
      readonly id: number
      readonly method: RequestMethod
      readonly params: RequestParams[RequestMethod]
    }
  | { readonly method: "initialized" }
  | { readonly id: number | string; readonly result: ServerRequestResult }
  | { readonly id: number | string; readonly error: typeof RpcError.Type }

interface Pending {
  readonly method: RequestMethod
  readonly answer: Deferred.Deferred<Schema.Json, CodexRequestFailed | CodexStopped>
}

export const startCodexAppServer = Effect.fnUntraced(function* (options: CodexAppServerOptions) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const scope = yield* Scope.Scope

  const child = yield* spawner
    .spawn(
      launchCommand(options.command, ["app-server"], {
        extendEnv: true,
        forceKillAfter: "2 seconds",
      }),
    )
    .pipe(
      Effect.tapError((cause) => warn("Codex could not start", cause)),
      Effect.mapError((error) =>
        Predicate.isTagged(error.reason, "NotFound")
          ? new CodexNotInstalled({ message: `${options.command} isn't installed` })
          : new CodexStopped({ message: `${options.command} could not start` }),
      ),
    )

  const outgoing = yield* Queue.unbounded<Uint8Array>()
  const terminated = yield* Deferred.make<never, CodexStopped>()
  const pending = new Map<number, Pending>()
  const encoder = new TextEncoder()
  let nextRequest = 0
  let stopped: CodexStopped | undefined
  let stderrTail = ""

  const write = (record: Outgoing) =>
    stopped === undefined
      ? Queue.offer(outgoing, encoder.encode(`${JSON.stringify(record)}\n`)).pipe(Effect.asVoid)
      : Effect.fail(stopped)

  const respond = (
    id: number | string,
    request: Effect.Effect<ServerRequestResult, typeof RpcError.Type>,
  ) =>
    request.pipe(
      Effect.matchEffect({
        onSuccess: (result) => write({ id, result }),
        onFailure: (error) => write({ id, error }),
      }),
      Effect.ignore,
      Effect.forkIn(scope),
      Effect.asVoid,
    )

  const answer = (request: ServerRequest): Effect.Effect<ServerRequestResult> => {
    switch (request.method) {
      case "item/commandExecution/requestApproval":
        return options.answer[request.method](request.params)
      case "item/fileChange/requestApproval":
        return options.answer[request.method](request.params)
      case "item/permissions/requestApproval":
        return options.answer[request.method](request.params)
      case "item/tool/call":
        return options.answer[request.method](request.params)
      default:
        return options.answer[request.method](request.params)
    }
  }

  const serve = (id: number | string, method: string, params: Schema.Json | undefined) => {
    if (!serverRequestMethods.has(method))
      return respond(id, Effect.fail({ code: -32601, message: `Glass doesn't handle ${method}` }))

    const decoded = decodeServerRequest({ method, params })

    if (Exit.isFailure(decoded))
      return warn(`Codex sent a ${method} request Glass can't read`, decoded.cause).pipe(
        Effect.andThen(respond(id, Effect.fail({ code: -32602, message: "Invalid params" }))),
      )

    return respond(id, answer(decoded.value))
  }

  const deliver = (method: string, params: Schema.Json | undefined) => {
    if (!notificationMethods.has(method)) return Effect.void

    const decoded = decodeNotification({ method, params })

    return Exit.isSuccess(decoded)
      ? options.deliver(decoded.value)
      : warn(`Codex sent a ${method} notification Glass can't read`, decoded.cause)
  }

  const settle = (id: number | string, outcome: Exit.Exit<Schema.Json, CodexRequestFailed>) => {
    if (!Predicate.isNumber(id)) return Effect.void

    const waiting = pending.get(id)

    if (waiting === undefined) return Effect.void

    pending.delete(id)

    return Deferred.done(waiting.answer, outcome)
  }

  const route = (line: string) =>
    Option.match(decodeIncoming(line), {
      onNone: () =>
        line.trim() === "" ? Effect.void : warn("Codex wrote a line Glass can't read", line),
      onSome: (record) => {
        if ("method" in record)
          return "id" in record
            ? serve(record.id, record.method, record.params)
            : deliver(record.method, record.params)

        if ("result" in record) return settle(record.id, Exit.succeed(record.result))

        const method = Predicate.isNumber(record.id) ? pending.get(record.id)?.method : undefined

        return settle(
          record.id,
          Exit.fail(
            new CodexRequestFailed({
              method: method ?? "unknown",
              code: record.error.code,
              message: record.error.message,
            }),
          ),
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
    Stream.runForEach((chunk) =>
      Effect.sync(() => {
        stderrTail = (stderrTail + chunk).slice(-STDERR_TAIL)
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

    yield* Fiber.join(stderr)
    const code = yield* child.exitCode.pipe(Effect.option)

    const exited = Option.match(code, {
      onNone: () => "Codex app-server stopped",
      onSome: (exitCode) => `Codex app-server exited with code ${exitCode}`,
    })

    const reason = stderrTail.trim()

    stopped = new CodexStopped({ message: reason === "" ? exited : `${exited}: ${reason}` })

    for (const waiting of pending.values()) yield* Deferred.fail(waiting.answer, stopped)
    pending.clear()
    yield* Deferred.fail(terminated, stopped)
  }).pipe(Effect.forkIn(scope))

  const request = <M extends RequestMethod>(method: M, params: RequestParams[M]) =>
    Effect.gen(function* () {
      const id = ++nextRequest
      const answered = yield* Deferred.make<Schema.Json, CodexRequestFailed | CodexStopped>()

      pending.set(id, { method, answer: answered })
      yield* write({ id, method, params })

      const result = yield* Deferred.await(answered).pipe(
        Effect.onInterrupt(() => Effect.sync(() => pending.delete(id))),
      )

      return yield* Schema.decodeUnknownEffect(requestResults[method])(result).pipe(
        Effect.tapError((error) => warn(`Codex answered ${method} unexpectedly`, error)),
        Effect.mapError(
          () =>
            new CodexRequestFailed({ method, message: `Codex answered ${method} unexpectedly` }),
        ),
      )
    })

  return {
    request,
    notify: (method) => write({ method }),
    terminated: Deferred.await(terminated),
  } satisfies CodexAppServer
})
