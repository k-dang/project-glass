import {
  type AgentHarness,
  type EngineSettings,
  harnessDefinitions,
  turnedOff,
} from "@glass/contracts"
import {
  Array as Arr,
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Predicate,
  Schema,
  type Scope,
  Stream,
} from "effect"
import { ChildProcessSpawner } from "effect/process"
import { join } from "node:path"
import { type AgentFailure, agentFailure, runnerFailureReason } from "./agentFailure"
import { argumentLength, launchCommand } from "./processes"
import { claudeTaskFlags, isolatedPiResources, piTaskFlags } from "./agentTools"
import {
  type AgentTask,
  type PlacedTask,
  type Invoke,
  schemaText,
  startFailure,
  unusableFailure,
  withSchema,
} from "./agentTask"
import { codexRunner } from "./codexRunner"
import { parsePiModelId } from "./piModelId"
import { SettingsStore } from "./SettingsStore"
import { warn } from "./diagnosticLog"

interface AgentRunner {
  readonly run: <A>(task: AgentTask<A>) => Effect.Effect<A, AgentFailure>
}

const claudeCodeName = harnessDefinitions["claude-code"].name

const piName = harnessDefinitions.pi.name

export const argumentLimit = 1000

const ClaudeEnvelope = Schema.Struct({
  is_error: Schema.optional(Schema.Boolean),
  result: Schema.optional(Schema.String),
  structured_output: Schema.optional(Schema.Unknown),
})

const claudeInvocation = <A>(
  command: string,
  engine: EngineSettings,
  task: PlacedTask<A>,
  instructionsFile: string,
) => {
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
    instructionsFile,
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

const commandFailure = (name: string) => (error: { readonly reason: unknown }) =>
  startFailure(name, Predicate.isTagged(error.reason, "NotFound"))

const claudeFlags = ["--strict-mcp-config", "--no-session-persistence", "--disable-slash-commands"]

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

  const services = Context.make(ChildProcessSpawner.ChildProcessSpawner, spawner).pipe(
    Context.add(FileSystem.FileSystem, fs),
  )

  const workingDirectory = fs.makeTempDirectoryScoped({ prefix: "glass-agent-" }).pipe(
    Effect.tapError((cause) => warn("Couldn't make the agent's directory", cause)),
    Effect.mapError(() =>
      agentFailure("storage", "Couldn't prepare a directory for the agent. Try again."),
    ),
  )

  const writeInstructions = Effect.fnUntraced(function* (
    engine: EngineSettings,
    { instructions, workingDirectory: directory }: PlacedTask<unknown>,
  ) {
    const { name } = harnessDefinitions[engine.harness]
    const file = join(directory, "instructions.md")
    yield* fs.writeFileString(file, instructions).pipe(
      Effect.tapError((cause) => warn("Couldn't write the agent's instructions", cause)),
      Effect.mapError(() =>
        agentFailure("storage", `Couldn't prepare ${name}'s instructions. Try again.`, engine),
      ),
    )

    return file
  })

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
    Effect.fn("runClaudeCode")(function* <A>(task: PlacedTask<A>) {
      const unusable = unusableFailure(claudeCodeName, task.subject, engine)

      const invocation = claudeInvocation(
        command,
        engine,
        task,
        yield* writeInstructions(engine, task),
      )

      const result = yield* execute(
        command,
        invocation.args,
        task.checkout,
        invocation.prompt,
      ).pipe(Effect.mapError(commandFailure(claudeCodeName)))

      const envelope = Option.getOrNull(yield* decodeClaude(result.stdout).pipe(Effect.option))

      if (result.code !== 0 || envelope?.is_error) {
        const output = `${result.stderr}\n${envelope === null ? result.stdout : (envelope.result ?? "")}`
        yield* warn(`${claudeCodeName} exited with code ${result.code}`, output)

        return yield* agentFailure(
          runnerFailureReason(output),
          `Claude Code could not write the ${task.subject}. Check that it is up to date, signed in, and can use this model, then try again.`,
          engine,
        )
      }

      const answer = envelope === null ? undefined : invocation.pick(envelope)

      if (answer === undefined) return yield* unusable("its output had no answer", result.stdout)

      return yield* Schema.decodeUnknownEffect(invocation.decode)(answer).pipe(
        Effect.catch((cause) => unusable("the answer didn't match the schema", cause)),
      )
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
    Effect.fn("runPiCli")(function* <A>(task: PlacedTask<A>) {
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
          yield* writeInstructions(engine, task),
        ],
        task.checkout,
        withSchema(task.prompt, schemaText(task)),
      ).pipe(
        Effect.mapError(() =>
          agentFailure("failed", "pi could not start. Check its installation.", engine),
        ),
      )

      if (result.code !== 0) {
        yield* warn(`${piName} exited with code ${result.code}`, result.stderr)

        return yield* failed(runnerFailureReason(result.stderr))
      }

      const unusable = unusableFailure(piName, task.subject, engine)

      const end = Arr.findLast(result.stdout.split("\n"), (line) => decodePiCliEnd(line))

      if (Option.isNone(end))
        return yield* unusable("its output had no agent_end event", result.stderr)

      const last = end.value.messages.at(-1)
      const answer = decodePiCliAnswer(last)

      if (Option.isNone(answer)) return yield* unusable("its last message wasn't an answer", last)

      const { stopReason, errorMessage = "", content } = answer.value

      if (stopReason === "error" || stopReason === "aborted") {
        yield* warn("pi's provider rejected the request", errorMessage)

        return yield* failed(runnerFailureReason(errorMessage))
      }

      if (stopReason !== "stop")
        return yield* unusable(`the model stopped with "${stopReason}"`, errorMessage)

      const text = content.flatMap((part) => ("text" in part ? [part.text] : [])).join("")

      return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(task.answer))(text).pipe(
        Effect.catch((cause) => unusable("the answer didn't match the schema", cause)),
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
    ).pipe(Effect.mapError(commandFailure(piName)))

    if (listed.code !== 0)
      return yield* agentFailure(
        "not-ready",
        "pi could not list its models. Check its installation.",
      )

    if (model !== null && !listsModel(listed.stdout, model)) return yield* noSuchModel

    return runPiCli(engine, model, piCommand)
  })

  const runners: Record<
    AgentHarness,
    (engine: EngineSettings, command: string) => Effect.Effect<Invoke, AgentFailure, Scope.Scope>
  > = {
    "claude-code": (engine, command) => Effect.succeed(runClaudeCode(engine, command)),
    pi: piCliRunner,
    codex: (engine, command) => codexRunner(engine, command).pipe(Effect.provideContext(services)),
  }

  const turnedOn = (harness: AgentHarness) =>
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

  const inWorkingDirectory = (engine: EngineSettings, invoke: Invoke): AgentRunner => ({
    run: Effect.fnUntraced(function* <A>(task: AgentTask<A>) {
      yield* turnedOn(engine.harness)

      return yield* invoke({ ...task, workingDirectory: yield* workingDirectory })
    }, Effect.scoped),
  })

  return Effect.fn("selectAgentRunner")((engine: EngineSettings) =>
    turnedOn(engine.harness).pipe(
      Effect.flatMap(({ command }) => runners[engine.harness](engine, command)),
      Effect.scoped,
      Effect.map((invoke) => inWorkingDirectory(engine, invoke)),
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
