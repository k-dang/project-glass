import type { AgentHarness } from "@glass/contracts"
import { Deferred, Effect, Layer, Schema } from "effect"
import { agentFailure, type AgentFailure } from "../src/agentFailure"
import { AgentRunners } from "../src/agentRunners"
import type { AgentTask } from "../src/agentTask"
import { counter } from "./counter"
import { filesIn } from "./filesIn"

type Reply = { readonly answer: unknown } | { readonly fail: AgentFailure["reason"] }

export type ScriptedReply = Reply | "hold"

export interface ScriptedSettings {
  readonly reply: ScriptedReply
  readonly ready?: "ready" | "hang" | AgentFailure["reason"]
}

interface ScriptedRun {
  readonly harness: AgentHarness
  readonly task: AgentTask<unknown>
  readonly files: ReadonlyArray<string>
}

export const scriptedAgentRunners = Effect.fnUntraced(function* (initial: ScriptedSettings) {
  let settings = initial
  let held = yield* Deferred.make<Reply>()
  const selections: Array<AgentHarness> = []
  const runs: Array<ScriptedRun> = []
  const selecting = counter()
  const started = counter()
  const interrupted = counter()

  const start = (run: ScriptedRun, reply: Effect.Effect<Reply>) => {
    runs.push(run)
    started.add()

    return reply
  }

  const answer = <A>(task: AgentTask<A>, reply: Reply): Effect.Effect<A, AgentFailure> =>
    "fail" in reply
      ? Effect.fail(agentFailure(reply.fail, `The scripted runner failed: ${reply.fail}.`))
      : Schema.decodeUnknownEffect(task.answer)(reply.answer).pipe(
          Effect.mapError(() =>
            agentFailure("unusable-output", `The scripted runner's ${task.subject} won't decode.`),
          ),
        )

  const layer = Layer.succeed(
    AgentRunners,
    AgentRunners.of({
      select: (engineSettings) =>
        Effect.gen(function* () {
          const ready = settings.ready ?? "ready"
          selections.push(engineSettings.harness)
          selecting.add()

          if (ready === "hang") return yield* Effect.never

          if (ready !== "ready")
            return yield* agentFailure(ready, `The scripted runner isn't ready: ${ready}.`)

          return {
            run: <A>(task: AgentTask<A>) =>
              Effect.suspend(() =>
                start(
                  {
                    harness: engineSettings.harness,
                    task,
                    files: filesIn(task.checkout),
                  },
                  settings.reply === "hold" ? Deferred.await(held) : Effect.succeed(settings.reply),
                ),
              ).pipe(
                Effect.flatMap((reply) => answer(task, reply)),
                Effect.mapError((failure) =>
                  agentFailure(failure.reason, failure.message, engineSettings),
                ),
                Effect.onInterrupt(() => Effect.sync(interrupted.add)),
              ),
          }
        }).pipe(Effect.onInterrupt(() => Effect.sync(interrupted.add))),
    }),
  )

  return {
    layer,
    selections,
    runs,
    selected: selecting.reached,
    ran: started.reached,
    interrupted: interrupted.reached,
    configure: (next: ScriptedSettings) =>
      Effect.sync(() => {
        settings = next
      }),
    release: (reply: Reply) =>
      Effect.gen(function* () {
        settings = { ...settings, reply }
        const releasing = held
        held = yield* Deferred.make<Reply>()
        yield* Deferred.succeed(releasing, reply)
      }),
  }
})
