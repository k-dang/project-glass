import type { FollowedRepository, SetupRun, ThreadError } from "@glass/contracts"
import { Context, DateTime, Effect, Fiber, Layer, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import { stripVTControlCharacters } from "node:util"
import { warn } from "./diagnosticLog"
import { LocalCheckouts } from "./LocalCheckouts"
import type { FailedSetup } from "./prompt"
import { Transcripts } from "./Transcripts"
import { WriteLock } from "./writeLock"

const setupLock = WriteLock.keyed("WorktreeSetup.thread")

const KEPT_OUTPUT = 16_000

const readable = (output: string) =>
  stripVTControlCharacters(output)
    .replaceAll("\r\n", "\n")
    .split("\n")
    .map((line) => line.slice(line.lastIndexOf("\r") + 1))
    .join("\n")
    .trim()

const failureIn = ({ command, output, ended }: SetupRun) =>
  ended?.failure ? { command, output, failure: ended.failure } : null

interface NewWorktree {
  readonly threadId: string
  readonly repository: FollowedRepository
  readonly folder: string
}

export class WorktreeSetup extends Context.Service<
  WorktreeSetup,
  {
    readonly run: (
      worktree: NewWorktree,
      turnId: string,
    ) => Effect.Effect<FailedSetup | null, ThreadError>
  }
>()("@glass/server/WorktreeSetup") {
  static readonly layer = Layer.effect(
    WorktreeSetup,
    Effect.gen(function* () {
      const checkouts = yield* LocalCheckouts
      const transcripts = yield* Transcripts
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

      const execute = Effect.fnUntraced(function* (
        command: string,
        cwd: string,
        printed: (output: string) => Effect.Effect<void>,
      ) {
        const child = yield* spawner.spawn(
          ChildProcess.make(command, [], {
            cwd,
            shell: true,
            stdin: "ignore",
            extendEnv: true,
            forceKillAfter: "2 seconds",
          }),
        )

        let output = ""

        const reading = yield* child.all.pipe(
          Stream.decodeText(),
          Stream.groupedWithin(1_000, "250 millis"),
          Stream.runForEach((chunks) => {
            output = (output + chunks.join("")).slice(-KEPT_OUTPUT)

            return printed(readable(output))
          }),
          Effect.forkScoped,
        )

        const code = Number(yield* child.exitCode)

        // WARNING: a program the command left running can hold its output open for good.
        yield* Fiber.join(reading).pipe(Effect.timeoutOption("2 seconds"))

        return code === 0 ? null : `failed with exit code ${code}`
      }, Effect.scoped)

      const runCommand = Effect.fnUntraced(function* (
        threadId: string,
        turnId: string,
        command: string,
        folder: string,
      ) {
        let run: SetupRun = {
          turnId,
          command,
          startedAt: yield* DateTime.now,
          output: "",
          ended: null,
        }

        const show = (output: string) =>
          Effect.suspend(() => {
            run = { ...run, output }

            return transcripts.showSetup(threadId, run)
          })

        yield* show("")

        const failure = yield* execute(command, folder, show).pipe(
          Effect.catch((cause) =>
            warn("Couldn't run a setup command", cause).pipe(Effect.as("couldn't run")),
          ),
          Effect.timeoutOrElse({
            duration: "10 minutes",
            orElse: () => Effect.succeed("was stopped after 10 minutes"),
          }),
        )

        const finished: SetupRun = { ...run, ended: { at: yield* DateTime.now, failure } }
        yield* transcripts.saveSetup(threadId, finished)

        return finished
      })

      return WorktreeSetup.of({
        run: Effect.fn("WorktreeSetup.run")(function* ({ threadId, repository, folder }, turnId) {
          return yield* setupLock.exclusive(
            threadId,
            Effect.gen(function* () {
              const setup = yield* transcripts.setup(threadId)

              if (setup === null) return null

              if (setup.run !== null) return setup.agentStarted ? null : failureIn(setup.run)

              const checkout = yield* checkouts
                .get(repository)
                .pipe(Effect.catchTag("InvalidLocalCheckout", () => Effect.succeed(null)))

              if (checkout === null || checkout.setupCommand === null) return null

              return yield* runCommand(threadId, turnId, checkout.setupCommand, folder).pipe(
                Effect.map(failureIn),
                Effect.raceFirst(transcripts.turnOver(threadId, turnId).pipe(Effect.as(null))),
                Effect.ensuring(transcripts.dropSetup(threadId)),
              )
            }),
          )
        }),
      })
    }),
  )
}
