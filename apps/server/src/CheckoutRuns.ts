import {
  type EngineSettings,
  type CheckoutRunReason,
  type EngineFeature,
  type NoCredentials,
  type PullRequestRef,
  type Revision,
  type StaleRevision,
} from "@glass/contracts"
import {
  Context,
  Data,
  type Duration,
  Effect,
  Layer,
  Predicate,
  type Schema,
  type Scope,
} from "effect"
import type { AgentFailure } from "./agentFailure"
import type { AgentTools } from "./agentTools"
import { AgentRunners } from "./agentRunners"
import { type CheckoutFailure, Checkouts, checkoutProblem } from "./Checkouts"
import { engineSettingsOf, SettingsStore } from "./SettingsStore"
import type { InputReadError } from "./github/GitHubClient"
import { annotateUnit, recordDuration } from "./wideEvents"
import { warn } from "./diagnosticLog"

export class CheckoutRunFailure extends Data.TaggedError("CheckoutRunFailure")<{
  readonly reason: CheckoutRunReason
  readonly message: string
  readonly runner: EngineSettings | null
}> {}

export const checkoutRunFailure = (
  reason: CheckoutRunReason,
  message: string,
  runner: EngineSettings | null = null,
) => new CheckoutRunFailure({ reason, message, runner })

const agentFailureReasons: Record<AgentFailure["reason"], CheckoutRunReason> = {
  "not-installed": "not-ready",
  "not-ready": "not-ready",
  authentication: "runner",
  failed: "runner",
  "unusable-output": "unusable-output",
  storage: "storage",
}

const fromAgentFailure = ({ reason, message, runner }: AgentFailure) =>
  checkoutRunFailure(agentFailureReasons[reason], message, runner)

interface CheckoutTask<A> {
  readonly instructions: string
  readonly prompt: string
  readonly answer: Schema.Decoder<A>
  readonly tools: AgentTools
}

interface CheckoutRun<I, A> {
  readonly pr: PullRequestRef
  readonly revision: Revision
  readonly subject: "Tour" | "Agent review" | "answer"
  readonly timeout: Duration.Input
  readonly read: (pr: PullRequestRef, revision: Revision) => Effect.Effect<I, InputReadError>
  readonly task: (input: I) => Effect.Effect<CheckoutTask<A>, CheckoutRunFailure>
  readonly ready?: Effect.Effect<void>
}

interface CheckoutAnswer<I, A> {
  readonly input: I
  readonly answer: A
}

interface CheckoutCopy<I> {
  readonly pr: PullRequestRef
  readonly revision: Revision
  readonly subject: "Tour" | "Agent review" | "answer"
  readonly folder: string
  readonly read: CheckoutRun<I, unknown>["read"]
}

interface CheckoutRunner {
  readonly engine: EngineSettings
  readonly run: <I, A>(
    run: CheckoutRun<I, A>,
  ) => Effect.Effect<CheckoutAnswer<I, A>, CheckoutRunFailure>
}

const readMaterial = <I>(
  {
    pr,
    revision,
    subject,
    read,
  }: Pick<CheckoutRun<I, unknown>, "pr" | "revision" | "subject" | "read">,
  engine: EngineSettings | null,
) =>
  read(pr, revision).pipe(
    Effect.tapError((cause) => warn(`Couldn't read the Revision for the ${subject}`, cause)),
    Effect.mapError((error) =>
      Predicate.isTagged(error, "StaleRevision")
        ? checkoutRunFailure(...checkoutProblem(error), engine)
        : checkoutRunFailure(
            "github",
            "Couldn't read the PR from GitHub. Check your connection, then try again.",
            engine,
          ),
    ),
  )

const checkoutError =
  (engine: EngineSettings | null) => (error: CheckoutFailure | StaleRevision | NoCredentials) => {
    const [reason, message] = checkoutProblem(error)

    return checkoutRunFailure(reason, message, engine)
  }

export class CheckoutRuns extends Context.Service<
  CheckoutRuns,
  {
    readonly select: (feature: EngineFeature) => Effect.Effect<CheckoutRunner, CheckoutRunFailure>
    readonly copy: <I>(copy: CheckoutCopy<I>) => Effect.Effect<I, CheckoutRunFailure, Scope.Scope>
  }
>()("@glass/server/CheckoutRuns") {
  static readonly layer = Layer.effect(
    CheckoutRuns,
    Effect.gen(function* () {
      const checkouts = yield* Checkouts
      const runners = yield* AgentRunners
      const settings = yield* SettingsStore

      const copy = Effect.fnUntraced(function* <I>(options: CheckoutCopy<I>) {
        yield* annotateUnit({ head: options.revision.head })

        const [input] = yield* Effect.all(
          [
            readMaterial(options, null),
            checkouts
              .checkoutInto(options.pr, options.revision, options.folder)
              .pipe(Effect.mapError(checkoutError(null))),
          ],
          { concurrency: 2 },
        )

        return input
      })

      const select = Effect.fnUntraced(function* (feature: EngineFeature) {
        const engine = yield* settings.read().pipe(
          Effect.map((current) => engineSettingsOf(current, feature)),
          Effect.mapError((error) => checkoutRunFailure("not-ready", error.message)),
        )

        const run = Effect.fnUntraced(function* <I, A>({
          pr,
          revision,
          subject,
          timeout,
          read,
          task,
          ready = Effect.void,
        }: CheckoutRun<I, A>) {
          const readiness = runners
            .select(engine)
            .pipe(Effect.mapError(fromAgentFailure), Effect.tap(ready))

          const prepare = readMaterial({ pr, revision, subject, read }, engine).pipe(
            Effect.flatMap((input) =>
              task(input).pipe(Effect.map((prepared) => ({ input, prepared }))),
            ),
          )

          const checkOut = checkouts
            .checkout(pr, revision)
            .pipe(Effect.mapError(checkoutError(engine)), recordDuration("checkout_ms"))

          yield* annotateUnit({
            harness: engine.harness,
            model: engine.model,
            head: revision.head,
          })

          const [selected, { input, prepared }, checkout] = yield* Effect.all(
            [readiness, prepare, checkOut],
            { concurrency: "unbounded" },
          )

          return yield* selected.run({ ...prepared, subject, checkout }).pipe(
            recordDuration("agent_ms"),
            Effect.map((answer) => ({ input, answer })),
            Effect.mapError(fromAgentFailure),
            Effect.timeoutOrElse({
              duration: timeout,
              orElse: () =>
                Effect.fail(
                  checkoutRunFailure(
                    "timeout",
                    `The agent took too long writing the ${subject}. Try again.`,
                    engine,
                  ),
                ),
            }),
          )
        }, Effect.scoped)

        return { engine, run } satisfies CheckoutRunner
      })

      return CheckoutRuns.of({ select, copy })
    }),
  )
}
