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
import { type AgentTools, claudeTools, piLoadsNothing, piTools } from "./agentTools"
import { parsePiModelId, piModelId } from "./piModelId"
import { SettingsStore } from "./SettingsStore"

export interface AgentTask<A> {
  readonly subject: string
  readonly instructions: string
  readonly prompt: string
  readonly answer: Schema.Decoder<A>
  readonly tools: AgentTools
  readonly checkout: string
}

interface AgentRunner {
  readonly run: <A>(task: AgentTask<A>) => Effect.Effect<A, AgentFailure>
}

const claudeCodeName = harnessDefinitions["claude-code"].name

const piName = harnessDefinitions.pi.name

const answerSchema = (answer: Schema.Decoder<unknown>): JsonSchema.JsonSchema => {
  const document = Schema.toJsonSchemaDocument(answer)

  return { ...document.schema, $defs: document.definitions }
}

// WARNING: Some endpoint security tools kill processes with an argument this long, as the process receives it, so longer schemas go in the prompt.
export const argumentLimit = 1000

const schemaText = (task: AgentTask<unknown>) => JSON.stringify(answerSchema(task.answer))

const withSchema = (prompt: string, schema: string) => `${prompt}\n\nOutput JSON Schema:\n${schema}`

const ClaudeEnvelope = Schema.Struct({
  is_error: Schema.optional(Schema.Boolean),
  result: Schema.optional(Schema.String),
  structured_output: Schema.optional(Schema.Unknown),
})

const claudeAnswer = <A>(command: string, task: AgentTask<A>) => {
  const schema = schemaText(task)

  return argumentLength(command, schema) < argumentLimit
    ? {
        flags: ["--json-schema", schema],
        prompt: task.prompt,
        pick: (envelope: typeof ClaudeEnvelope.Type) => envelope.structured_output,
        decode: task.answer,
      }
    : {
        flags: [],
        prompt: withSchema(task.prompt, schema),
        pick: (envelope: typeof ClaudeEnvelope.Type) => envelope.result,
        decode: Schema.fromJsonString(task.answer),
      }
}

const unusableFailure =
  (name: string, subject: string, engine: EngineSettings) =>
  (why: string, ...details: ReadonlyArray<unknown>) =>
    Effect.logWarning(`${name} returned an unusable ${subject}: ${why}`, ...details).pipe(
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

const claudeFlags = ["--strict-mcp-config", "--no-session-persistence", "--disable-slash-commands"]

const claudeRequiredFlags = [
  ...claudeFlags,
  "--restricted",
  "--setting-sources",
  "--tools",
  "--json-schema",
]

// WARNING: Each flag set keeps the user's settings files, and their hooks, away from the PR's files.
const claudeToolFlags: Record<AgentTools, ReadonlyArray<string>> = {
  none: ["--setting-sources", "", "--tools", ""],
  "read-only": ["--restricted", "--tools", claudeTools["read-only"].join(",")],
}

const piToolFlags: Record<AgentTools, ReadonlyArray<string>> = {
  none: ["--no-tools"],
  "read-only": ["--tools", piTools["read-only"].join(",")],
}

const piCliFlags = (tools: AgentTools) => [
  "--offline",
  "--no-session",
  ...piLoadsNothing,
  ...piToolFlags[tools],
]

// WARNING: pi --list-models matches its search fuzzily and prints a table of provider and model columns.
const listedModelIds = (listing: string) =>
  listing
    .split("\n")
    .slice(1)
    .map((row) => {
      const [provider = "", id = ""] = row.trim().split(/\s+/, 2)

      return piModelId({ provider, id })
    })

type PiModel = NonNullable<ReturnType<typeof parsePiModelId>>

const piModelFlags = (model: PiModel | null) =>
  model === null ? [] : ["--provider", model.provider, "--model", model.id]

const optionalFlag = (name: string, value: string | null) => (value === null ? [] : [name, value])

const logFailedRun = <A, E, R>(run: Effect.Effect<A, E, R>, command: string) =>
  run.pipe(
    Effect.scoped,
    Effect.tapError((cause) => Effect.logWarning(`Couldn't run ${command}`, cause)),
  )

const runnerStrategies = Effect.gen(function* () {
  const settings = yield* SettingsStore
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const fs = yield* FileSystem.FileSystem

  const workingDirectory = fs.makeTempDirectoryScoped({ prefix: "glass-agent-" }).pipe(
    Effect.tapError((cause) => Effect.logWarning("Couldn't make the agent's directory", cause)),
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
        process.stdout.pipe(
          Stream.decodeText(),
          Stream.runCollect,
          Effect.map((parts) => parts.join("")),
        ),
        process.stderr.pipe(
          Stream.decodeText(),
          Stream.runCollect,
          Effect.map((parts) => parts.join("")),
        ),
        process.exitCode,
      ],
      { concurrency: "unbounded" },
    )

    return { stdout, stderr, code }
  }, logFailedRun)

  const decodeClaude = Schema.decodeUnknownEffect(Schema.fromJsonString(ClaudeEnvelope))

  // WARNING: Both harnesses read the instructions from a file path, which keeps them out of argv, where endpoint security tools may kill long commands.
  const instructionsWriter =
    (directory: string, engine: EngineSettings, name: string) => (source: string) => {
      const instructions = join(directory, "instructions.md")

      return fs.writeFileString(instructions, source).pipe(
        Effect.tapError((cause) =>
          Effect.logWarning(`Couldn't write ${name}'s instructions`, cause),
        ),
        Effect.mapError(() =>
          agentFailure("storage", `Couldn't prepare ${name}'s instructions. Try again.`, engine),
        ),
        Effect.as(instructions),
      )
    }

  const runClaudeCode = (
    writeInstructions: (source: string) => Effect.Effect<string, AgentFailure>,
    engine: EngineSettings,
    claudeCommand: string,
  ): AgentRunner["run"] =>
    Effect.fn("runClaudeCode")(function* <A>(task: AgentTask<A>) {
      const unusable = unusableFailure(claudeCodeName, task.subject, engine)
      const channel = claudeAnswer(claudeCommand, task)

      const instructions = yield* writeInstructions(task.instructions)

      const result = yield* execute(
        claudeCommand,
        [
          "-p",
          ...claudeToolFlags[task.tools],
          ...claudeFlags,
          ...optionalFlag("--model", engine.model),
          ...optionalFlag("--effort", engine.effort),
          "--output-format",
          "json",
          "--append-system-prompt-file",
          instructions,
          ...channel.flags,
        ],
        task.checkout,
        channel.prompt,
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

      const answer = envelope === null ? undefined : channel.pick(envelope)

      if (answer === undefined) return yield* unusable("its output had no answer", result.stdout)

      return yield* Schema.decodeUnknownEffect(channel.decode)(answer).pipe(
        Effect.catch((error) =>
          unusable("the answer didn't match the schema", error.message, answer),
        ),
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

    if (
      Result.isFailure(help) ||
      help.success.code !== 0 ||
      claudeRequiredFlags.some((flag) => !help.success.stdout.includes(flag))
    )
      return yield* agentFailure(
        "not-ready",
        "Claude Code's required execution restrictions could not be verified. Update Claude Code and try again.",
      )

    return {
      run: runClaudeCode(instructionsWriter(cwd, engine, claudeCodeName), engine, claudeCommand),
    } satisfies AgentRunner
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

  const runPiCli = (
    writeInstructions: (source: string) => Effect.Effect<string, AgentFailure>,
    engine: EngineSettings,
    model: PiModel | null,
    piCommand: string,
  ): AgentRunner["run"] =>
    Effect.fn("runPiCli")(function* <A>(task: AgentTask<A>) {
      const failed = (reason: AgentFailure["reason"]) =>
        agentFailure(
          reason,
          `pi could not write the ${task.subject}. The provider's error is in Glass's backend log; check pi's login and model, then try again.`,
          engine,
        )

      const instructions = yield* writeInstructions(task.instructions)

      const result = yield* execute(
        piCommand,
        [
          "-p",
          "--mode",
          "json",
          ...piCliFlags(task.tools),
          ...piModelFlags(model),
          ...optionalFlag("--thinking", engine.effort),
          "--append-system-prompt",
          instructions,
        ],
        task.checkout,
        withSchema(task.prompt, schemaText(task)),
      ).pipe(
        Effect.mapError(() =>
          agentFailure("failed", "pi could not start. Check its installation.", engine),
        ),
      )

      if (result.code !== 0) {
        yield* Effect.logWarning("The pi CLI exited with an error", result.code, result.stderr)

        return yield* failed(runnerFailureReason(result.stderr))
      }

      const unusable = unusableFailure(piName, task.subject, engine)

      const end = Arr.findLast(result.stdout.split("\n"), (line) => decodePiCliEnd(line))

      if (Option.isNone(end)) return yield* unusable("its output had no agent_end event")

      const last = end.value.messages.at(-1)
      const answer = decodePiCliAnswer(last)

      if (Option.isNone(answer)) return yield* unusable("its last message wasn't an answer", last)

      const { stopReason, errorMessage = "", content } = answer.value

      if (stopReason === "error" || stopReason === "aborted") {
        yield* Effect.logWarning("pi's provider rejected the request", engine.model, errorMessage)

        return yield* failed(runnerFailureReason(errorMessage))
      }

      if (stopReason !== "stop")
        return yield* unusable(`the model stopped with "${stopReason}"`, errorMessage)

      const text = content.flatMap((part) => ("text" in part ? [part.text] : [])).join("")

      return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(task.answer))(text).pipe(
        Effect.catch((error) =>
          unusable("the answer didn't match the schema", error.message, text),
        ),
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

    const search = model === null ? [] : [model.id]

    const listed = yield* execute(piCommand, ["--offline", "--list-models", ...search], cwd).pipe(
      Effect.mapError(startFailure(piName)),
    )

    if (listed.code !== 0)
      return yield* agentFailure(
        "not-ready",
        "pi could not list its models. Check its installation.",
      )

    if (model !== null && !listedModelIds(listed.stdout).includes(piModelId(model)))
      return yield* noSuchModel

    return {
      run: runPiCli(instructionsWriter(cwd, engine, piName), engine, model, piCommand),
    } satisfies AgentRunner
  })

  const runners: Record<
    EngineHarness,
    (
      engine: EngineSettings,
      command: string,
    ) => Effect.Effect<AgentRunner, AgentFailure, Scope.Scope>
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

  return Effect.fn("selectAgentRunner")((engine: EngineSettings) =>
    turnedOn(engine.harness).pipe(
      Effect.flatMap(({ command }) => runners[engine.harness](engine, command)),
      Effect.map((runner): AgentRunner => ({
        run: (task) => Effect.andThen(turnedOn(engine.harness), runner.run(task)),
      })),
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
    readonly select: (
      settings: EngineSettings,
    ) => Effect.Effect<AgentRunner, AgentFailure, Scope.Scope>
  }
>()("@glass/server/AgentRunners") {
  static readonly layer = Layer.effect(
    AgentRunners,
    Effect.map(runnerStrategies, (select) => AgentRunners.of({ select })),
  )
}
