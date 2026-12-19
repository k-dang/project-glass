import {
  type EngineHarness,
  type EngineSettings,
  harnessDefinitions,
  turnedOff,
} from "@glass/contracts"
import {
  Array as Arr,
  Context,
  Effect,
  FileSystem,
  type JsonSchema,
  Layer,
  Option,
  Predicate,
  Result,
  Schema,
  type Scope,
  Stream,
} from "effect"
import { ChildProcessSpawner } from "effect/process"
import { join } from "node:path"
import { type AgentFailure, agentFailure, runnerFailureReason } from "./agentFailure"
import { argumentLength, launchCommand } from "./processes"
import { type AgentTools, claudeTaskFlags, isolatedPiResources, piTaskFlags } from "./agentTools"
import { parsePiModelId } from "./piModelId"
import { SettingsStore } from "./SettingsStore"
import { piExited, restrictionsFailed, warn } from "./diagnosticLog"

export interface AgentTask<A> {
  readonly subject: string
  readonly instructions: string
  readonly prompt: string
  readonly answer: Schema.Decoder<A>
  readonly tools: AgentTools
  readonly checkout: string
}

interface FileTask<A> extends Omit<AgentTask<A>, "instructions"> {
  readonly instructionsFile: string
}

type Invoke = <A>(task: FileTask<A>) => Effect.Effect<A, AgentFailure>

interface AgentRunner {
  readonly run: <A>(task: AgentTask<A>) => Effect.Effect<A, AgentFailure>
}

const claudeCodeName = harnessDefinitions["claude-code"].name

const piName = harnessDefinitions.pi.name

const answerSchema = (answer: Schema.Decoder<unknown>): JsonSchema.JsonSchema => {
  const document = Schema.toJsonSchemaDocument(answer)

  return { ...document.schema, $defs: document.definitions }
}

export const argumentLimit = 1000

const schemaText = (task: FileTask<unknown>) => JSON.stringify(answerSchema(task.answer))

const withSchema = (prompt: string, schema: string) => `${prompt}\n\nOutput JSON Schema:\n${schema}`

const ClaudeEnvelope = Schema.Struct({
  is_error: Schema.optional(Schema.Boolean),
  result: Schema.optional(Schema.String),
  structured_output: Schema.optional(Schema.Unknown),
})

const claudeInvocation = <A>(command: string, engine: EngineSettings, task: FileTask<A>) => {
  const schema = schemaText(task)

  const args = [
    "-p",
    ...claudeTaskFlags[task.tools],
    ...claudeFlags,
    ...optionalFlag("--model", engine.model),
    ...optionalFlag("--effort", engine.effort),
    "--output-format",
    "json",
    "--append-system-prompt-file",
    task.instructionsFile,
  ]

  return argumentLength(command, schema) < argumentLimit
    ? {
        args: [...args, "--json-schema", schema],
        prompt: task.prompt,
        pick: (envelope: typeof ClaudeEnvelope.Type) => envelope.structured_output,
        decode: task.answer,
      }
    : {
        args,
        prompt: withSchema(task.prompt, schema),
        pick: (envelope: typeof ClaudeEnvelope.Type) => envelope.result,
        decode: Schema.fromJsonString(task.answer),
      }
}

const unusableFailure =
  (name: string, subject: string, engine: EngineSettings) =>
  (
    why:
      | "The agent returned no answer"
      | "The agent returned an answer in the wrong format"
      | "pi ended without an agent_end event"
      | "The final pi message was not an answer"
      | "pi stopped for an unexpected reason",
  ) =>
    warn(why).pipe(
      Effect.andThen(
        Effect.fail(
          agentFailure(
            "unusable-output",
            `${name} returned an unusable ${subject}. Try again.`,
            engine,
          ),
        ),
      ),
    )

const startFailure = (name: string) => (error: { readonly reason: unknown }) => {
  const missing = Predicate.isTagged(error.reason, "NotFound")

  return agentFailure(
    missing ? "not-installed" : "not-ready",
    missing ? `${name} is not installed.` : `${name} could not start. Check its installation.`,
  )
}

const claudeFlags = [
  "--strict-mcp-config",
  "--no-session-persistence",
  "--disable-slash-commands",
] as const

const claudeRequiredFlags = [
  ...claudeFlags,
  "--restricted",
  "--setting-sources",
  "--tools",
  "--json-schema",
] as const

const missingClaudeFlags = (help: string) => {
  const options = new Set(
    Array.from(help.matchAll(/^ *(?:-\w, )?(--[\w-]+)(?= {2,}| <| \[|$)/gm), ([, flag]) => flag),
  )

  return claudeRequiredFlags.filter((flag) => !options.has(flag))
}

const listsModel = (listing: string, model: PiModel) => {
  const [header = "", ...rows] = listing.split("\n")
  const id = header.indexOf("model")
  const context = header.indexOf("context")

  if (!header.startsWith("provider ") || id < 0 || context <= id) return false

  return rows.some(
    (row) =>
      row.slice(0, id).trimEnd() === model.provider &&
      row.slice(id, context).trimEnd() === model.id,
  )
}

type PiModel = NonNullable<ReturnType<typeof parsePiModelId>>

const piModelFlags = (model: PiModel | null) =>
  model === null ? [] : ["--provider", model.provider, "--model", model.id]

const optionalFlag = (name: string, value: string | null) => (value === null ? [] : [name, value])

const logFailedRun = <A, E, R>(run: Effect.Effect<A, E, R>) =>
  run.pipe(
    Effect.scoped,
    Effect.tapError((cause) => warn("Couldn't run the agent command", cause)),
  )

const runnerStrategies = Effect.gen(function* () {
  const settings = yield* SettingsStore
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const fs = yield* FileSystem.FileSystem

  const workingDirectory = fs.makeTempDirectoryScoped({ prefix: "glass-agent-" }).pipe(
    Effect.tapError((cause) => warn("Couldn't make the agent's directory", cause)),
    Effect.mapError(() =>
      agentFailure("storage", "Couldn't prepare a directory for the agent. Try again."),
    ),
  )

  const execute = Effect.fnUntraced(function* (
    command: string,
    args: ReadonlyArray<string>,
    cwd: string,
    input = "",
  ) {
    const process = yield* spawner.spawn(
      launchCommand(command, args, {
        cwd,
        stdin: Stream.make(new TextEncoder().encode(input)),
        extendEnv: true,
      }),
    )

    const [stdout, stderr, code] = yield* Effect.all(
      [
        process.stdout.pipe(Stream.decodeText(), Stream.mkString),
        process.stderr.pipe(Stream.decodeText(), Stream.mkString),
        process.exitCode,
      ],
      { concurrency: "unbounded" },
    )

    return { stdout, stderr, code }
  }, logFailedRun)

  const decodeClaude = Schema.decodeUnknownEffect(Schema.fromJsonString(ClaudeEnvelope))

  const runClaudeCode = (engine: EngineSettings, command: string): Invoke =>
    Effect.fn("runClaudeCode")(function* <A>(task: FileTask<A>) {
      const unusable = unusableFailure(claudeCodeName, task.subject, engine)
      const invocation = claudeInvocation(command, engine, task)

      const result = yield* execute(
        command,
        invocation.args,
        task.checkout,
        invocation.prompt,
      ).pipe(
        Effect.mapError(() =>
          agentFailure("failed", "Claude Code could not start. Check your installation.", engine),
        ),
      )

      const envelope = Option.getOrNull(yield* decodeClaude(result.stdout).pipe(Effect.option))

      if (result.code !== 0 || envelope?.is_error)
        return yield* agentFailure(
          runnerFailureReason(`${result.stderr}\n${envelope?.result ?? ""}`),
          `Claude Code could not write the ${task.subject}. Check its login and model availability, then try again.`,
          engine,
        )

      const answer = envelope === null ? undefined : invocation.pick(envelope)

      if (answer === undefined) return yield* unusable("The agent returned no answer")

      return yield* Schema.decodeUnknownEffect(invocation.decode)(answer).pipe(
        Effect.catch(() => unusable("The agent returned an answer in the wrong format")),
      )
    })

  const claudeReady = Schema.decodeUnknownEffect(
    Schema.fromJsonString(Schema.Struct({ loggedIn: Schema.Boolean })),
  )

  const claudeRunner = Effect.fnUntraced(function* (engine: EngineSettings, claudeCommand: string) {
    const cwd = yield* workingDirectory

    const [status, help] = yield* Effect.all(
      [
        execute(claudeCommand, ["auth", "status", "--json"], cwd).pipe(Effect.result),
        execute(claudeCommand, ["--help"], cwd).pipe(Effect.result),
      ],
      { concurrency: "unbounded" },
    )

    if (Result.isFailure(status)) return yield* startFailure(claudeCodeName)(status.failure)

    const loginFailure = agentFailure(
      "not-ready",
      "Claude Code's login could not be verified. Run claude auth login.",
    )

    const ready = yield* claudeReady(status.success.stdout).pipe(
      Effect.mapError(() => loginFailure),
    )

    if (!ready.loggedIn || status.success.code !== 0) return yield* loginFailure

    if (Result.isFailure(help)) return yield* startFailure(claudeCodeName)(help.failure)

    const missing = missingClaudeFlags(help.success.stdout)

    if (help.success.code !== 0 || missing.length > 0) {
      yield* restrictionsFailed(help.success.code, help.success.stdout.length, missing)

      return yield* agentFailure(
        "not-ready",
        "Claude Code's required execution restrictions could not be verified. Update Claude Code and try again.",
      )
    }

    return runClaudeCode(engine, claudeCommand)
  })

  const decodePiCliEnd = Schema.decodeUnknownOption(
    Schema.fromJsonString(
      Schema.Struct({ type: Schema.Literal("agent_end"), messages: Schema.Array(Schema.Unknown) }),
    ),
  )

  const decodePiCliAnswer = Schema.decodeUnknownOption(
    Schema.Struct({
      stopReason: Schema.String,
      errorMessage: Schema.optional(Schema.String),
      content: Schema.Array(
        Schema.Union([
          Schema.Struct({ type: Schema.Literal("text"), text: Schema.String }),
          Schema.Struct({
            type: Schema.String.check(Schema.makeFilter((type) => type !== "text")),
          }),
        ]),
      ),
    }),
  )

  const runPiCli = (engine: EngineSettings, model: PiModel | null, piCommand: string): Invoke =>
    Effect.fn("runPiCli")(function* <A>(task: FileTask<A>) {
      const failed = (reason: AgentFailure["reason"]) =>
        agentFailure(
          reason,
          `pi could not write the ${task.subject}. Check pi's login and model, then try again.`,
          engine,
        )

      const result = yield* execute(
        piCommand,
        [
          "-p",
          "--mode",
          "json",
          "--offline",
          "--no-session",
          ...piTaskFlags(task.tools),
          ...piModelFlags(model),
          ...optionalFlag("--thinking", engine.effort),
          "--append-system-prompt",
          task.instructionsFile,
        ],
        task.checkout,
        withSchema(task.prompt, schemaText(task)),
      ).pipe(
        Effect.mapError(() =>
          agentFailure("failed", "pi could not start. Check its installation.", engine),
        ),
      )

      if (result.code !== 0) {
        yield* piExited(result.code)

        return yield* failed(runnerFailureReason(result.stderr))
      }

      const unusable = unusableFailure(piName, task.subject, engine)

      const end = Arr.findLast(result.stdout.split("\n"), (line) => decodePiCliEnd(line))

      if (Option.isNone(end)) return yield* unusable("pi ended without an agent_end event")

      const last = end.value.messages.at(-1)
      const answer = decodePiCliAnswer(last)

      if (Option.isNone(answer)) return yield* unusable("The final pi message was not an answer")

      const { stopReason, errorMessage = "", content } = answer.value

      if (stopReason === "error" || stopReason === "aborted") {
        yield* warn("pi's provider rejected the request")

        return yield* failed(runnerFailureReason(errorMessage))
      }

      if (stopReason !== "stop") return yield* unusable("pi stopped for an unexpected reason")

      const text = content.flatMap((part) => ("text" in part ? [part.text] : [])).join("")

      return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(task.answer))(text).pipe(
        Effect.catch(() => unusable("The agent returned an answer in the wrong format")),
      )
    })

  const piCliRunner = Effect.fnUntraced(function* (engine: EngineSettings, piCommand: string) {
    const cwd = yield* workingDirectory
    const model = engine.model === null ? null : parsePiModelId(engine.model)

    const noSuchModel = agentFailure(
      "not-ready",
      `pi has no model ${engine.model}. Run pi --list-models to see yours, then change it in Settings.`,
    )

    if (model === undefined) return yield* noSuchModel

    const search =
      model === null || /^[-@]/.test(model.provider) ? [] : [`${model.provider} ${model.id}`]

    const listed = yield* execute(
      piCommand,
      ["--offline", ...isolatedPiResources, "--list-models", ...search],
      cwd,
    ).pipe(Effect.mapError(startFailure(piName)))

    if (listed.code !== 0)
      return yield* agentFailure(
        "not-ready",
        "pi could not list its models. Check its installation.",
      )

    if (model !== null && !listsModel(listed.stdout, model)) return yield* noSuchModel

    return runPiCli(engine, model, piCommand)
  })

  const runners: Record<
    EngineHarness,
    (engine: EngineSettings, command: string) => Effect.Effect<Invoke, AgentFailure, Scope.Scope>
  > = {
    "claude-code": claudeRunner,
    pi: piCliRunner,
  }

  const turnedOn = (harness: EngineHarness) =>
    settings.read().pipe(
      Effect.mapError(() =>
        agentFailure("not-ready", "Glass couldn't read its settings. Try again."),
      ),
      Effect.flatMap(({ harnesses }) =>
        harnesses[harness].enabled
          ? Effect.succeed(harnesses[harness])
          : Effect.fail(agentFailure("not-ready", turnedOff(harness))),
      ),
    )

  const withInstructions = (engine: EngineSettings, invoke: Invoke): AgentRunner => ({
    run: Effect.fnUntraced(function* <A>({ instructions, ...task }: AgentTask<A>) {
      yield* turnedOn(engine.harness)
      const name = harnessDefinitions[engine.harness].name
      const instructionsFile = join(yield* workingDirectory, "instructions.md")
      yield* fs.writeFileString(instructionsFile, instructions).pipe(
        Effect.tapError((cause) => warn("Couldn't write the agent's instructions", cause)),
        Effect.mapError(() =>
          agentFailure("storage", `Couldn't prepare ${name}'s instructions. Try again.`, engine),
        ),
      )

      return yield* invoke({ ...task, instructionsFile })
    }, Effect.scoped),
  })

  return Effect.fn("selectAgentRunner")((engine: EngineSettings) =>
    turnedOn(engine.harness).pipe(
      Effect.flatMap(({ command }) => runners[engine.harness](engine, command)),
      Effect.scoped,
      Effect.map((invoke) => withInstructions(engine, invoke)),
      Effect.timeoutOrElse({
        duration: "30 seconds",
        orElse: () =>
          Effect.fail(
            agentFailure(
              "not-ready",
              "Checking the agent's installation and model took too long. Try again.",
            ),
          ),
      }),
    ),
  )
})

export class AgentRunners extends Context.Service<
  AgentRunners,
  {
    readonly select: (settings: EngineSettings) => Effect.Effect<AgentRunner, AgentFailure>
  }
>()("@glass/server/AgentRunners") {
  static readonly layer = Layer.effect(
    AgentRunners,
    Effect.map(runnerStrategies, (select) => AgentRunners.of({ select })),
  )
}
